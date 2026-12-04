// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

#include "clingo_solver.h"

#include <algorithm>
#include <limits>
#include <mutex>

namespace node_clingo
{

    struct ModelCollector : Clingo::SolveEventHandler
    {
        std::vector<std::string>& answers;
        explicit ModelCollector(std::vector<std::string>& initialAnswers) : answers(initialAnswers) {}
        bool on_model(Clingo::Model& model) override
        {
            auto symbols = model.symbols();
            if (symbols.empty())
            {
                answers.push_back("");
                return true;
            }

            std::stringstream answerStream;

            for (size_t i = 0; i < symbols.size(); ++i)
            {
                std::string symbolString = symbols[i].to_string();

                if (symbolString.empty())
                {
                    continue;
                }

                if (i > 0)
                {
                    answerStream << std::endl;
                }
                answerStream << symbolString;
            }

            answers.push_back(answerStream.str());

            return true;
        }
    };

    SolveResult ClingoSolver::solve(const Query& query)
    {
        std::vector<ClingoLogMessage> logMessages;
        std::vector<std::string> localAnswers;
        bool todayCalled = false;
        bool usesTime = false;
        // The last epoch millisecond at which every @daysSince answer holds.
        int64_t daysSinceHoldsUntil = std::numeric_limits<int64_t>::max();
        std::string currentKey;
        const TimePoint now =
            query.now_ms ? TimePoint{std::chrono::milliseconds{*query.now_ms}} : std::chrono::system_clock::now();
        auto timeStart = std::chrono::high_resolution_clock::now();

        Clingo::Logger logger = [&logMessages](Clingo::WarningCode code, char const* message) {
            logMessages.push_back({code, code == Clingo::WarningCode::RuntimeError, message});
        };

        try
        {
            Clingo::Control control{{}, logger, MAX_CLINGO_LOG_MESSAGES};

            std::vector<Clingo::Part> parts;

            Clingo::AST::with_builder(control, [&](Clingo::AST::ProgramBuilder& builder) {
                for (const auto& program : query.programs)
                {
                    currentKey = program->key;
                    if (!program->ast_nodes.empty())
                    {
                        // One program at a time, so the fixed visit order
                        // cannot deadlock. See Program::ast_mutex.
                        std::lock_guard<std::mutex> lock(program->ast_mutex);
                        for (const auto& node : program->ast_nodes)
                        {
                            builder.add(node);
                        }
                    }
                    else
                    {
                        // Content that did not pre-parse; its nodes are
                        // local to this call.
                        Clingo::AST::parse_string(
                            program->content.c_str(),
                            [&builder](Clingo::AST::Node node) { builder.add(node); },
                            logger);
                    }
                }
            });
            parts.emplace_back("base", Clingo::SymbolSpan{});

            auto timeAfterAdd = std::chrono::high_resolution_clock::now();

            const auto handlers = node_clingo::get_function_handlers(now, query.today, daysSinceHoldsUntil);

            Clingo::GroundCallback ground_cb = [&todayCalled, &usesTime, &handlers](
                                                   Clingo::Location,
                                                   char const* name,
                                                   Clingo::SymbolSpan args,
                                                   Clingo::SymbolSpanCallback symbolCallback) {
                auto it = handlers.find(name);
                if (it != handlers.end())
                {
                    const std::string function = name;
                    if (function == "today")
                    {
                        todayCalled = true;
                    }
                    if (function == "today" || function == "daysSince")
                    {
                        usesTime = true;
                    }
                    it->second(args, symbolCallback);
                }
            };

            currentKey.clear();
            control.ground(parts, ground_cb);

            auto timeAfterGround = std::chrono::high_resolution_clock::now();

            ModelCollector collector{localAnswers};

            auto handle = control.solve(Clingo::SymbolicLiteralSpan{}, &collector);
            handle.get();

            auto timeAfterSolve = std::chrono::high_resolution_clock::now();

            // A result of the clock expires when an answer of @today or
            // @daysSince changes. A solve given its time has the same answers
            // at any time.
            int64_t validUntil = 0;
            if (!query.now_ms)
            {
                if (todayCalled)
                {
                    validUntil = next_local_midnight_epoch_ms();
                }
                if (daysSinceHoldsUntil != std::numeric_limits<int64_t>::max())
                {
                    validUntil = validUntil ? std::min(validUntil, daysSinceHoldsUntil) : daysSinceHoldsUntil;
                }
            }

            return {
                .answers = std::move(localAnswers),
                .logs = std::move(logMessages),
                .stats =
                    {
                        .glue = std::chrono::microseconds(0), // set by the caller
                        .add = std::chrono::duration_cast<std::chrono::microseconds>(timeAfterAdd - timeStart),
                        .ground = std::chrono::duration_cast<std::chrono::microseconds>(timeAfterGround - timeAfterAdd),
                        .solve =
                            std::chrono::duration_cast<std::chrono::microseconds>(timeAfterSolve - timeAfterGround),
                    },
                .valid_until = validUntil,
                .usesTime = usesTime,
            };
        }
        catch (const std::exception& e)
        {
            throw ClingoSolveException(e.what(), std::move(logMessages), currentKey);
        }
    }
} // namespace node_clingo
