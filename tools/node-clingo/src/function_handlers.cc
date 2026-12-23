// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

#include "function_handlers.h"
#include "helpers.h"

#include <algorithm>
#include <chrono>
#include <cstring>
#include <sstream>

#if !defined(__GNUC__) || (__GNUC__ < 13)
#define USE_FORMAT_FALLBACK 1
#else
#define USE_FORMAT_FALLBACK 0
#endif

#if USE_FORMAT_FALLBACK
#include <ctime>
#include <iomanip>
#include <time.h>
#else
#include <format>
#endif

namespace node_clingo
{

    void handle_concatenate(Clingo::SymbolSpan arguments, Clingo::SymbolSpanCallback symbolCallback)
    {
        std::string result;

        for (size_t i = 0; i < arguments.size(); ++i)
        {
            auto type = arguments[i].type();

            if (type == Clingo::SymbolType::String)
            {
                result += arguments[i].string();
            }
            else if (type == Clingo::SymbolType::Number)
            {
                result += std::to_string(arguments[i].number());
            }
            else if (type == Clingo::SymbolType::Function)
            {
                result += arguments[i].to_string();
            }
        }

        auto symbol = Clingo::String(result.c_str());
        symbolCallback({&symbol, 1});
    }

    void handle_days_since(
        Clingo::SymbolSpan arguments,
        Clingo::SymbolSpanCallback symbolCallback,
        int64_t& holds_until)
    {
        if (arguments.size() != 1)
        {
            throw std::invalid_argument("daysSince expects exactly 1 argument");
        }

        auto type = arguments[0].type();
        if (type != Clingo::SymbolType::String)
        {
            auto symbol = Clingo::Number(0);
            symbolCallback({&symbol, 1});
            return;
        }

        const char* date_str = arguments[0].string();
        std::chrono::system_clock::time_point date_point = parse_iso_date(date_str);

        if (date_point == std::chrono::system_clock::time_point{})
        {
            auto symbol = Clingo::Number(0);
            symbolCallback({&symbol, 1});
            return;
        }

        auto now_point = std::chrono::system_clock::now();
        auto duration = now_point - date_point;
        int days = std::chrono::duration_cast<std::chrono::duration<int, std::ratio<86400>>>(duration).count();

        // The count truncates towards zero, so it changes when the time since
        // the date reaches the next whole day or, before the date, passes the
        // last one. Before the date it changes within the millisecond at
        // `changes_at`, so that millisecond does not count as holding.
        constexpr int64_t DAY_MS = 86400000;
        const int64_t date_ms =
            std::chrono::duration_cast<std::chrono::milliseconds>(date_point.time_since_epoch()).count();
        const int64_t changes_at = date_ms + (days < 0 ? days : days + 1) * DAY_MS;
        holds_until = std::min(holds_until, changes_at - 1);

        auto symbol = Clingo::Number(days);
        symbolCallback({&symbol, 1});
    }

    void handle_today(Clingo::SymbolSpan arguments, Clingo::SymbolSpanCallback symbolCallback)
    {
        if (arguments.size() != 0)
        {
            throw std::invalid_argument("today expects 0 arguments");
        }

#if USE_FORMAT_FALLBACK
        time_t now = time(nullptr);
        std::tm time_buffer = localtime_safe(&now);
        std::stringstream dateStream;
        dateStream << std::put_time(&time_buffer, "%Y-%m-%d");
        const auto today_str = dateStream.str();
#else
        const auto now_point = std::chrono::system_clock::now();
        const auto current_zone = std::chrono::current_zone();
        const std::chrono::zoned_time localZonedTime{current_zone, now_point};
        const auto today_str = std::format("{:%Y-%m-%d}", localZonedTime);
#endif

        auto symbol = Clingo::String(today_str.c_str());
        symbolCallback({&symbol, 1});
    }

    void handle_wrap(Clingo::SymbolSpan arguments, Clingo::SymbolSpanCallback symbolCallback)
    {
        if (arguments.size() != 1)
        {
            throw std::invalid_argument("wrap expects exactly 1 argument");
        }

        auto arg_type = arguments[0].type();
        std::string text_to_wrap;

        if (arg_type == Clingo::SymbolType::String || arg_type == Clingo::SymbolType::Function)
        {
            text_to_wrap = arguments[0].string();
        }
        else if (arg_type == Clingo::SymbolType::Number)
        {
            // skip
        }
        else
        {
            throw std::invalid_argument("wrap: unsupported argument type");
        }

        // Wrap text with line width of 27 (as specified in the original implementation)
        std::vector<std::string> lines = text_wrap(text_to_wrap, 27);

        // Create result with HTML escaping and <br/> tags
        std::string result;

        result.reserve(lines.size() * (27 + 5));

        for (size_t i = 0; i < lines.size(); ++i)
        {
            result += html_escape(lines[i]);
            if (i < lines.size() - 1)
            {
                result += "<br/>";
            }
        }

        auto symbol = Clingo::String(result.c_str());
        symbolCallback({&symbol, 1});
    }

    void handle_trim(Clingo::SymbolSpan arguments, Clingo::SymbolSpanCallback symbolCallback)
    {
        if (arguments.size() != 1)
        {
            throw std::invalid_argument("trim expects exactly 1 argument");
        }

        if (arguments[0].type() != Clingo::SymbolType::String)
        {
            symbolCallback({&arguments[0], 1});
            return;
        }

        const auto result = trim_whitespace(arguments[0].string());
        auto symbol = Clingo::String(result.c_str());
        symbolCallback({&symbol, 1});
    }

    void handle_resource_part(
        Clingo::SymbolSpan arguments,
        Clingo::SymbolSpanCallback symbolCallback,
        ResourcePart part)
    {
        if (arguments.size() != 1)
        {
            throw std::invalid_argument("resource part handler expects exactly 1 argument");
        }

        std::string result;
        if (arguments[0].type() == Clingo::SymbolType::String)
        {
            result = extract_resource_part(arguments[0].string(), part);
        }

        auto symbol = Clingo::String(result.c_str());
        symbolCallback({&symbol, 1});
    }

    std::unordered_map<std::string, FunctionHandler> get_function_handlers(int64_t& days_since_holds_until)
    {
        std::unordered_map<std::string, FunctionHandler> handlers = {
            {"concatenate", handle_concatenate},
            {"daysSince",
             [&days_since_holds_until](auto args, auto symbolCallback) {
                 handle_days_since(args, symbolCallback, days_since_holds_until);
             }},
            {"today", handle_today},
            {"wrap", handle_wrap},
            {"trim", handle_trim},
            {"resourcePrefix",
             [](auto args, auto symbolCallback) { handle_resource_part(args, symbolCallback, ResourcePart::PREFIX); }},
            {"resourceType",
             [](auto args, auto symbolCallback) { handle_resource_part(args, symbolCallback, ResourcePart::TYPE); }},
            {"resourceIdentifier", [](auto args, auto symbolCallback) {
                 handle_resource_part(args, symbolCallback, ResourcePart::IDENTIFIER);
             }}};
        return handlers;
    }

} // namespace node_clingo
