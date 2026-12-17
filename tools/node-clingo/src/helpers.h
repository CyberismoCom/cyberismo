// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

#ifndef NODE_CLINGO_HELPERS_H
#define NODE_CLINGO_HELPERS_H

#include <chrono>
#include <ctime>
#include <iomanip>
#include <sstream>
#include <string>
#include <vector>

#include "xxhash.h"

#ifdef ENABLE_CPP_LOGS
#include <iostream>
#define LOG(msg) std::cout << "[C++] " << msg << std::endl
#else
#define LOG(msg)                                                                                                       \
    do                                                                                                                 \
    {                                                                                                                  \
    } while (0)
#endif
/**
 * Thread-safe, cross-platform localtime.
 * Uses localtime_s on Windows, localtime_r on POSIX.
 */
inline std::tm localtime_safe(const std::time_t* time)
{
    std::tm result{};
#ifdef _WIN32
    localtime_s(&result, time);
#else
    localtime_r(time, &result);
#endif
    return result;
}

namespace node_clingo
{

    using Hash = XXH64_hash_t;

    /**
     * Enum for resource name parts.
     */
    enum class ResourcePart
    {
        PREFIX = 0,    // Module prefix (e.g., "base")
        TYPE = 1,      // Resource type (e.g., "fieldTypes")
        IDENTIFIER = 2 // Resource identifier (e.g., "owner")
    };

    /**
     * Escapes HTML special characters in a string.
     * Used for the @wrap function implementation.
     * @param input The input string.
     * @returns The HTML-escaped string.
     */
    std::string html_escape(const std::string& input);

    /**
     * Wraps text to a specified line width, similar to Python's textwrap.
     * @param text The text to wrap.
     * @param line_width The maximum width of each line.
     * @returns A vector of strings, each representing a line of the wrapped
     * text.
     */
    std::vector<std::string> text_wrap(const std::string& text, size_t line_width);

    /**
     * Removes the whitespace at the start and the end of a UTF-8 string.
     * Used for the @trim function implementation. Removes the same
     * characters as String.prototype.trim in JavaScript: the ASCII
     * whitespace, the no-break spaces, the other Unicode space separators,
     * and the line and paragraph separators. Keeps the whitespace inside
     * the string.
     * @param input The input string, in UTF-8.
     * @returns The string without its leading and trailing whitespace.
     */
    std::string trim_whitespace(const std::string& input);

    /**
     * Parses an ISO 8601 date string into a time_point. Returns epoch on
     * failure.
     * @param iso_date The date string in ISO 8601 format (YYYY-MM-DD).
     * @returns The time_point value representing the date, or epoch on error.
     */
    std::chrono::system_clock::time_point parse_iso_date(const std::string& iso_date);

    /**
     * Extracts a part of a resource name in the format "prefix/type/identifier".
     * @param resource The resource name string.
     * @param part Resource part to extract (PREFIX, TYPE, or IDENTIFIER)
     * @returns The extracted part, or empty string if the format is invalid.
     */
    std::string extract_resource_part(const std::string& resource, ResourcePart part);

    /**
     * Returns current epoch milliseconds.
     */
    int64_t current_epoch_ms();

    /**
     * Returns epoch milliseconds for the next local midnight.
     */
    int64_t next_local_midnight_epoch_ms();

} // namespace node_clingo

#endif // NODE_CLINGO_HELPERS_H
