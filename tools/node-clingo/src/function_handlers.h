// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

#ifndef NODE_CLINGO_FUNCTION_HANDLERS_H
#define NODE_CLINGO_FUNCTION_HANDLERS_H

#include <chrono>
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <unordered_map>

#include <clingo.hh>

namespace node_clingo
{

    using FunctionHandler =
        std::function<void(Clingo::SymbolSpan arguments, Clingo::SymbolSpanCallback symbolCallback)>;

    using TimePoint = std::chrono::system_clock::time_point;

    /**
     * Handler for the @concatenate function.
     * Concatenates string arguments.
     */
    void handle_concatenate(Clingo::SymbolSpan arguments, Clingo::SymbolSpanCallback symbolCallback);

    /**
     * Handler for the @days_since function.
     * Calculates the number of whole days from a date to `now`, and lowers
     * `holds_until` to the last epoch millisecond at which that count holds.
     */
    void handle_days_since(
        Clingo::SymbolSpan arguments,
        Clingo::SymbolSpanCallback symbolCallback,
        TimePoint now,
        int64_t& holds_until);

    /**
     * Handler for the @today function.
     * Returns `today` if given, else the date of `now` in the local time zone.
     */
    void handle_today(
        Clingo::SymbolSpan arguments,
        Clingo::SymbolSpanCallback symbolCallback,
        TimePoint now,
        const std::optional<std::string>& today);

    /**
     * Handler for the @wrap function.
     * Wraps a value within a specified range. Also escapes the result.
     */
    void handle_wrap(Clingo::SymbolSpan arguments, Clingo::SymbolSpanCallback symbolCallback);

    /**
     * Get the map of function names to their handlers.
     * @param now The time of the solve, which the date functions use.
     * @param today The date that @today gives, if the caller gave one.
     * @param days_since_holds_until Lowered by each @daysSince call to the last
     *        epoch millisecond at which its answer holds.
     * @returns The unordered map containing function handlers.
     */
    std::unordered_map<std::string, FunctionHandler> get_function_handlers(
        TimePoint now,
        const std::optional<std::string>& today,
        int64_t& days_since_holds_until);

} // namespace node_clingo

#endif // NODE_CLINGO_FUNCTION_HANDLERS_H
