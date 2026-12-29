// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

#include "helpers.h"

#include <chrono>
#include <sstream>
#include <string>
#include <vector>

// Use fallback if GCC version is defined and less than 14
// Let's delete this once GCC 14 is default
#if defined(__GNUC__) && (__GNUC__ < 14)
#define USE_CHRONO_FROM_STREAM_FALLBACK 1
#else
#define USE_CHRONO_FROM_STREAM_FALLBACK 0
#endif

#if USE_CHRONO_FROM_STREAM_FALLBACK
#include <ctime>
#include <iomanip>
#endif

namespace node_clingo
{

    std::string html_escape(const std::string& input)
    {
        std::string result;
        result.reserve(input.size());

        static const std::string amp = "&amp;";
        static const std::string lt = "&lt;";
        static const std::string gt = "&gt;";

        for (char c : input)
        {
            switch (c)
            {
                case '&':
                    result += amp;
                    break;
                case '<':
                    result += lt;
                    break;
                case '>':
                    result += gt;
                    break;
                default:
                    result += c;
                    break;
            }
        }

        return result;
    }

    std::vector<std::string> text_wrap(const std::string& text, size_t line_width)
    {
        std::vector<std::string> result;
        std::string line;
        line.reserve(line_width);

        // Split input text into words
        std::istringstream wordStream(text);
        std::vector<std::string> words;
        words.reserve(text.size() / 3);
        std::string word;
        while (wordStream >> word)
        {
            words.push_back(word);
        }

        if (words.empty())
        {
            return result;
        }

        line = words[0];
        for (size_t i = 1; i < words.size(); ++i)
        {
            if (line.length() + 1 + words[i].length() <= line_width)
            {
                // Word fits on current line with a space
                line.push_back(' ');
                line.append(words[i]);
            }
            else
            {
                // Word doesn't fit, add current line to result and start a new line
                result.push_back(line);
                line = words[i];
            }
        }

        // Don't forget the last line
        if (!line.empty())
        {
            result.push_back(line);
        }

        return result;
    }

    std::chrono::system_clock::time_point parse_iso_date(const std::string& iso_date)
    {
        std::istringstream dateStream(iso_date);

        // List of ISO date formats to try, notice that fallback does not support extended offset for now
#if USE_CHRONO_FROM_STREAM_FALLBACK
        const std::vector<std::string> date_formats = {
            "%Y-%m-%dT%TZ", // e.g., 2023-10-26T12:00:00Z (Explicit UTC)
            "%Y-%m-%dT%T",  // e.g., 2023-10-26T12:00:00 (Assumed UTC if no TZ info)
            "%Y-%m-%d"      // e.g., 2023-10-26 (Assumed 00:00:00 UTC)
        };
#else
        const std::vector<std::string> date_formats = {
            "%FT%T%Ez", // e.g., 2023-10-26T12:00:00-05:00 (ISO 8601 with extended offset)
            "%FT%TZ",   // e.g., 2023-10-26T12:00:00Z (Explicit UTC)
            "%FT%T",    // e.g., 2023-10-26T12:00:00 (Assumed UTC if no TZ info)
            "%F"        // e.g., 2023-10-26 (Assumed 00:00:00 UTC)
        };
#endif

        for (const auto& dateFormat : date_formats)
        {
            // Reset the stringstream state for each attempt
            dateStream.clear();
            dateStream.str(iso_date);

#if USE_CHRONO_FROM_STREAM_FALLBACK
            // Fallback: std::get_time + timegm
            std::tm timeComponents{};
            dateStream >> std::get_time(&timeComponents, dateFormat.c_str());

            if (!dateStream.fail())
            {
                // If parsing succeeded, convert to time_point
                // Note: timegm interprets struct tm as UTC
                std::time_t unixTimestamp = timegm(&timeComponents);
                if (unixTimestamp != (std::time_t)-1)
                { // timegm returns -1 on error
                    return std::chrono::system_clock::from_time_t(unixTimestamp);
                }
            }
#else
            std::chrono::system_clock::time_point date_point;
            if (std::chrono::from_stream(dateStream, dateFormat.c_str(), date_point))
            {
                // Successfully parsed
                return date_point;
            }
#endif
        }

        // Return epoch time_point on parsing failure for all formats
        return std::chrono::system_clock::time_point{};
    }

    std::string extract_resource_part(const std::string& resource, ResourcePart part)
    {
        if (resource.empty())
        {
            return "";
        }

        size_t first_slash = resource.find('/');
        if (first_slash == std::string::npos)
        {
            return "";
        }

        size_t second_slash = resource.find('/', first_slash + 1);
        if (second_slash == std::string::npos)
        {
            return "";
        }

        size_t third_slash = resource.find('/', second_slash + 1);
        if (third_slash != std::string::npos)
        {
            return "";
        }

        switch (part)
        {
            case ResourcePart::PREFIX:
                return resource.substr(0, first_slash);
            case ResourcePart::TYPE:
                return resource.substr(first_slash + 1, second_slash - first_slash - 1);
            case ResourcePart::IDENTIFIER:
                return resource.substr(second_slash + 1);
        }

        return "";
    }

    namespace
    {
        // The whitespace that String.prototype.trim in JavaScript removes.
        bool is_trimmed_space(char32_t code_point)
        {
            return (code_point >= 0x09 && code_point <= 0x0D) || code_point == 0x20 || code_point == 0xA0 ||
                   code_point == 0x1680 || (code_point >= 0x2000 && code_point <= 0x200A) || code_point == 0x2028 ||
                   code_point == 0x2029 || code_point == 0x202F || code_point == 0x205F || code_point == 0x3000 ||
                   code_point == 0xFEFF;
        }

        // Decodes the UTF-8 code point that starts at `pos`. Returns its
        // length in bytes, or 0 when the bytes there are not valid UTF-8.
        size_t decode_utf8(const std::string& input, size_t pos, char32_t& code_point)
        {
            const auto lead = static_cast<unsigned char>(input[pos]);
            size_t length;
            if (lead < 0x80)
            {
                code_point = lead;
                return 1;
            }
            else if ((lead & 0xE0) == 0xC0)
            {
                length = 2;
                code_point = lead & 0x1F;
            }
            else if ((lead & 0xF0) == 0xE0)
            {
                length = 3;
                code_point = lead & 0x0F;
            }
            else if ((lead & 0xF8) == 0xF0)
            {
                length = 4;
                code_point = lead & 0x07;
            }
            else
            {
                return 0;
            }
            if (pos + length > input.size())
            {
                return 0;
            }
            for (size_t i = 1; i < length; ++i)
            {
                const auto next = static_cast<unsigned char>(input[pos + i]);
                if ((next & 0xC0) != 0x80)
                {
                    return 0;
                }
                code_point = (code_point << 6) | (next & 0x3F);
            }
            // An overlong form is not valid UTF-8.
            static const char32_t smallest[] = {0, 0, 0x80, 0x800, 0x10000};
            return code_point < smallest[length] ? 0 : length;
        }
    } // namespace

    std::string trim_whitespace(const std::string& input)
    {
        char32_t code_point;
        size_t start = 0;
        while (start < input.size())
        {
            const size_t length = decode_utf8(input, start, code_point);
            if (length == 0 || !is_trimmed_space(code_point))
            {
                break;
            }
            start += length;
        }

        size_t end = input.size();
        while (end > start)
        {
            // Step back to the first byte of the last code point.
            size_t last = end - 1;
            while (last > start && (static_cast<unsigned char>(input[last]) & 0xC0) == 0x80)
            {
                --last;
            }
            if (decode_utf8(input, last, code_point) != end - last || !is_trimmed_space(code_point))
            {
                break;
            }
            end = last;
        }

        return input.substr(start, end - start);
    }

    int64_t current_epoch_ms()
    {
        auto now = std::chrono::system_clock::now().time_since_epoch();
        return std::chrono::duration_cast<std::chrono::milliseconds>(now).count();
    }

    int64_t next_local_midnight_epoch_ms()
    {
        time_t now = time(nullptr);
        std::tm local_tm = localtime_safe(&now);
        local_tm.tm_isdst = -1; // let the system determine DST
        local_tm.tm_hour = 0;
        local_tm.tm_min = 0;
        local_tm.tm_sec = 0;
        local_tm.tm_mday += 1;
        time_t next_midnight = mktime(&local_tm);
        return static_cast<int64_t>(next_midnight) * 1000LL;
    }

} // namespace node_clingo
