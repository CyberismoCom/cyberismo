// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

#ifndef NODE_CLINGO_FUNCTION_HANDLERS_H
#define NODE_CLINGO_FUNCTION_HANDLERS_H

#include <cstdint>
#include <functional>
#include <string>
#include <unordered_map>

#include <clingo.hh>

namespace node_clingo
{

    using FunctionHandler =
        std::function<void(Clingo::SymbolSpan arguments, Clingo::SymbolSpanCallback symbolCallback)>;

    /**
     * Handler for the @concatenate function.
     * Concatenates string arguments.
     */
    void handle_concatenate(Clingo::SymbolSpan arguments, Clingo::SymbolSpanCallback symbolCallback);

    /**
     * Handler for the @days_since function.
     * Calculates the number of whole days from a date to now, and lowers
     * `holds_until` to the last epoch millisecond at which that count holds.
     */
    void handle_days_since(
        Clingo::SymbolSpan arguments,
        Clingo::SymbolSpanCallback symbolCallback,
        int64_t& holds_until);

    /**
     * Handler for the @today function.
     * Returns the current date.
     */
    void handle_today(Clingo::SymbolSpan arguments, Clingo::SymbolSpanCallback symbolCallback);

    /**
     * Handler for the @wrap function.
     * Wraps a value within a specified range. Also escapes the result.
     */
    void handle_wrap(Clingo::SymbolSpan arguments, Clingo::SymbolSpanCallback symbolCallback);

    /**
     * Handler for the @trim function.
     * Removes the whitespace at the start and the end of a string. Returns
     * any other value unchanged.
     */
    void handle_trim(Clingo::SymbolSpan arguments, Clingo::SymbolSpanCallback symbolCallback);

    /**
     * Get the map of function names to their handlers.
     * @param days_since_holds_until Lowered by each @daysSince call to the last
     *        epoch millisecond at which its answer holds.
     * @returns The unordered map containing function handlers.
     */
    std::unordered_map<std::string, FunctionHandler> get_function_handlers(int64_t& days_since_holds_until);

} // namespace node_clingo

#endif // NODE_CLINGO_FUNCTION_HANDLERS_H
