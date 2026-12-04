// SPDX-FileCopyrightText: Cyberismo Ltd and contributors
// SPDX-License-Identifier: AGPL-3.0-only

#ifndef NODE_CLINGO_PROGRAM_STORE_H
#define NODE_CLINGO_PROGRAM_STORE_H

#include <algorithm>
#include <atomic>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include <clingo.hh>

#include "helpers.h"
#include "xxhash.h"

namespace node_clingo
{
    using KeyHash = int;

    // Program with categories
    struct Program
    {
        std::string key;
        std::string content;
        std::vector<Clingo::AST::Node> ast_nodes; // Pre-parsed AST; empty = text fallback
        std::vector<KeyHash> categories;
        Hash hash;
        /**
         * Serializes replay (ProgramBuilder::add) of these AST nodes.
         *
         * Replay mutates the tree despite taking it by const reference:
         * clingo's SAST is an intrusive handle whose refcount is a plain
         * `unsigned` inside the shared node, and parsing a comparison guard
         * copies that handle. Two threads replaying one tree can lose an
         * increment and free a node still held by the store.
         *
         * Per program is enough because every parse mints fresh nodes, so no
         * two programs share one. Grounding and solving stay concurrent.
         */
        mutable std::mutex ast_mutex;
        Program(
            std::string key_,
            std::string content_,
            std::vector<Clingo::AST::Node> ast_nodes_,
            std::vector<KeyHash> categories_,
            Hash hash_)
            : key(std::move(key_)), content(std::move(content_)), ast_nodes(std::move(ast_nodes_)),
              categories(std::move(categories_)), hash(hash_)
        {
        }
    };

    struct Query
    {
        std::vector<std::shared_ptr<const Program>> programs;
        Hash hash;
        // Time of the solve in epoch milliseconds, if the caller gave one;
        // the solve uses the system clock otherwise.
        std::optional<int64_t> now_ms;
        // Date that @today gives, as YYYY-MM-DD, if the caller gave one with
        // the time; the date of the time in the local time zone otherwise.
        std::optional<std::string> today;

        /**
         * Key to cache a result of this query under. A result that used the
         * given time of the solve serves that time, and that date, only; any
         * other result serves every time, under the plain hash.
         * @param usesTime Whether the result used the time of the solve.
         */
        Hash cacheKey(bool usesTime) const
        {
            if (!usesTime || !now_ms)
            {
                return hash;
            }
            const Hash timed = XXH3_64bits_withSeed(&*now_ms, sizeof(*now_ms), hash);
            return today ? XXH3_64bits_withSeed(today->data(), today->size(), timed) : timed;
        }
    };

    // Program store
    class ProgramStore {

      private:
        std::unordered_map<KeyHash, std::shared_ptr<const Program>> programs;
        std::unordered_map<KeyHash, std::vector<std::shared_ptr<const Program>>> programs_by_category;
        std::unordered_map<std::string, KeyHash> key_to_hash;
        std::atomic<int> next_key = 0;
        std::vector<std::shared_ptr<const Program>> programByReferences(const std::vector<std::string>& references);

        KeyHash getOrCreateHash(const std::string& key);
        bool removeProgram(KeyHash keyHash);

      public:
        ProgramStore() = default;
        ~ProgramStore() = default;
        /**
         * Adds a program to the program store
         * @param key The key of the program
         * @param content The content of the program
         * @param categories The categories of the program
         */
        void addProgram(const std::string& key, const std::string& content, const std::vector<std::string>& categories);
        /**
         * Removes a program from the program store
         * @param key The key of the program
         * @returns true if the program was found and removed, false if it didn't exist
         */
        bool removeProgramByKey(const std::string& key);
        /**
         * Removes all programs from the program store
         */
        void removeAllPrograms();
        /**
         * Prepares a query for the program store
         * @param query The query
         * @param categories The categories
         * @returns The query
         */
        Query prepareQuery(const std::string& query, const std::vector<std::string>& categories);
    };

} // namespace node_clingo

#endif // NODE_CLINGO_PROGRAM_STORE_H