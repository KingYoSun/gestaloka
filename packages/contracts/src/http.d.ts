export interface paths {
    "/api/health": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            service: "gestaloka";
                            /** @enum {string} */
                            status: "ok";
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/session": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            noticeCategories?: ("operator" | "message" | "friend" | "system")[];
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/stories": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    since?: string;
                    until?: string;
                    worldId?: string;
                    character?: "mine" | string;
                    author?: string;
                    player?: string;
                    title?: string;
                    bookmarked?: "1";
                    sort?: "updated" | "newest" | "oldest" | "player" | "author" | "title";
                    before?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            items: {
                                /** Format: uuid */
                                id: string;
                                /** Format: uuid */
                                worldId: string;
                                worldTitle: string;
                                title: string;
                                author: string;
                                player?: string;
                                /** Format: date-time */
                                publishedAt?: string;
                                mine: boolean;
                                public?: boolean;
                                bookmarked?: boolean;
                                /** Format: date-time */
                                updatedAt?: string;
                                latestEpisode?: number;
                                hasImage?: boolean;
                                hasIcon?: boolean;
                                image?: string | null;
                                icon?: string | null;
                            }[];
                            /** Format: uuid */
                            next: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/stories/characters": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query: {
                    worldId: string;
                    storyId?: string;
                    before?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            items: {
                                /** Format: uuid */
                                id: string;
                                name: string;
                                selected: boolean;
                            }[];
                            /** Format: uuid */
                            next: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/stories/worlds": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    before?: string;
                    worldId?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            items: {
                                /** Format: uuid */
                                id: string;
                                title: string;
                            }[];
                            /** Format: uuid */
                            next: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/stories/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    since?: string;
                    until?: string;
                    sort?: "number" | "newest" | "oldest";
                    after?: string;
                    episode?: string;
                    image?: "1";
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            story: {
                                /** Format: uuid */
                                id: string;
                                /** Format: uuid */
                                worldId: string;
                                worldTitle: string;
                                title: string;
                                author: string;
                                player?: string;
                                /** Format: date-time */
                                publishedAt?: string;
                                mine: boolean;
                                public?: boolean;
                                bookmarked?: boolean;
                            };
                            episodes: {
                                number: number;
                                /** Format: date-time */
                                publishedAt: string;
                                title?: string;
                            }[];
                            episode: {
                                number: number;
                                /** Format: date-time */
                                publishedAt: string;
                                title?: string;
                                body: string;
                                hasImage?: boolean;
                                /** Format: byte */
                                image?: string;
                            };
                            hasNextEpisode: boolean;
                            previousEpisode?: number | null;
                            nextEpisode?: number | null;
                            next: number | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/stories/{id}/bookmark": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        bookmarked: boolean;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            bookmarked: boolean;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/stories": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": ({
                        /** Format: uuid */
                        requestId: string;
                        body: string;
                        /** Format: byte */
                        image?: string;
                        episodeTitle?: string;
                        title: string;
                        author: string;
                        characters?: string[];
                        /** @description trueにすると、ログインしていない人を含む誰でも読める。省略すると世界の参加者だけが読める */
                        public?: boolean;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        body: string;
                        /** Format: byte */
                        image?: string;
                        episodeTitle?: string;
                        /** Format: uuid */
                        storyId: string;
                    }) | {
                        /** @enum {string} */
                        operation: "edit";
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        storyId: string;
                        episode?: number;
                        episodeTitle?: string | null;
                        title?: string;
                        author?: string;
                        addCharacters?: string[];
                        removeCharacters?: string[];
                        body?: string;
                        /** Format: byte */
                        image?: string | null;
                        public?: boolean;
                    } | {
                        /** @enum {string} */
                        operation: "delete";
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        storyId: string;
                        episode?: number;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            storyId: string;
                            episode: number;
                            /** @enum {string} */
                            deleted?: "story" | "episode";
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                        }[];
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        prompt: string;
                        playerSettings?: string;
                        budgetUsd: number;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                202: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            inventoryLimits?: {
                                /** @description 人物の手持ち枠 */
                                carrySlots: number;
                                /** @description 保管庫の標準枠 */
                                storageSlots: number;
                                /** @description バンドルに収められる通常枠の合計。既定は15 */
                                bundleSlots?: number;
                                /** @description 人物が同時に身に付けられる品の数。既定は6 */
                                attachSlots?: number;
                                /** @description 身に付けた品1つが手持ち枠に足せる枠数の上限。既定は15 */
                                attachCarrySlots?: number;
                                /** @description 物品の1枠あたりの標準個数 */
                                unitsPerSlot: number;
                                /** @description 人物の技能枠。既定は50。手持ち枠の有効・無効にかかわらず適用する */
                                skillSlots: number;
                            };
                            inventoryCapacity?: boolean;
                            /** Format: uuid */
                            id: string;
                            prompt: string;
                            playerSettings?: string;
                            startingItems?: {
                                /** @description 物品の呼称 */
                                label: string;
                                /** @description 個数 */
                                count: number;
                                /**
                                 * Format: uuid
                                 * @description 物品の系列ID
                                 */
                                seriesId: string;
                                /** @description 1枠あたりの個数。省くと世界の標準、unlimitedなら何個でも1枠 */
                                unitsPerSlot?: number | "unlimited";
                            }[];
                            needs?: {
                                /**
                                 * Format: uuid
                                 * @description 欲求のID。物品の効果と状態の印が参照する
                                 */
                                id: string;
                                /** @description 欲求の呼称 */
                                label: string;
                                /** @description 発生したときに本人へ残る状態の本文 */
                                text: string;
                                /** @description カウンタの最大値（手番数） */
                                turns: number;
                                /** @description カウンタが残っている間の、発生の上限 */
                                through: number;
                                /** @description カウンタが0になった後の、発生の上限 */
                                throughAtZero: number;
                                /**
                                 * @description 出現個体と召喚個体に、現れた時点で状態を付ける上限
                                 * @default 0
                                 */
                                instantThrough: number;
                            }[];
                            /** Format: date-time */
                            createdAt: string;
                            /** @enum {string} */
                            state: "generating" | "ready" | "running" | "paused" | "finished" | "joining" | "playing" | "play_paused";
                            at: number;
                            target: number;
                            hasParticipant: boolean;
                            publication: {
                                title: string;
                                description: string;
                                published: boolean;
                                accepting: boolean;
                                /** @default 1 */
                                freePlayerLimit: number;
                                /** @default null */
                                waitlistUrl: string | null;
                                playerList: boolean;
                                instantNpcMultiplier: number;
                                deathJudgment: boolean;
                                /** @enum {string} */
                                combatMode: "pve" | "pvp";
                                respawnEnabled: boolean;
                                deathCriteria: string;
                                /** Format: uuid */
                                deathPlaceId: string | null;
                                nonCombatAreas: {
                                    /** Format: uuid */
                                    rootId: string;
                                    memberPlaceIds: string[];
                                }[];
                                /** @default [] */
                                nonCombatPlaceSeries: string[];
                            };
                            error: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            inventoryLimits?: {
                                /** @description 人物の手持ち枠 */
                                carrySlots: number;
                                /** @description 保管庫の標準枠 */
                                storageSlots: number;
                                /** @description バンドルに収められる通常枠の合計。既定は15 */
                                bundleSlots?: number;
                                /** @description 人物が同時に身に付けられる品の数。既定は6 */
                                attachSlots?: number;
                                /** @description 身に付けた品1つが手持ち枠に足せる枠数の上限。既定は15 */
                                attachCarrySlots?: number;
                                /** @description 物品の1枠あたりの標準個数 */
                                unitsPerSlot: number;
                                /** @description 人物の技能枠。既定は50。手持ち枠の有効・無効にかかわらず適用する */
                                skillSlots: number;
                            };
                            inventoryCapacity?: boolean;
                            /** Format: uuid */
                            id: string;
                            prompt: string;
                            playerSettings?: string;
                            startingItems?: {
                                /** @description 物品の呼称 */
                                label: string;
                                /** @description 個数 */
                                count: number;
                                /**
                                 * Format: uuid
                                 * @description 物品の系列ID
                                 */
                                seriesId: string;
                                /** @description 1枠あたりの個数。省くと世界の標準、unlimitedなら何個でも1枠 */
                                unitsPerSlot?: number | "unlimited";
                            }[];
                            needs?: {
                                /**
                                 * Format: uuid
                                 * @description 欲求のID。物品の効果と状態の印が参照する
                                 */
                                id: string;
                                /** @description 欲求の呼称 */
                                label: string;
                                /** @description 発生したときに本人へ残る状態の本文 */
                                text: string;
                                /** @description カウンタの最大値（手番数） */
                                turns: number;
                                /** @description カウンタが残っている間の、発生の上限 */
                                through: number;
                                /** @description カウンタが0になった後の、発生の上限 */
                                throughAtZero: number;
                                /**
                                 * @description 出現個体と召喚個体に、現れた時点で状態を付ける上限
                                 * @default 0
                                 */
                                instantThrough: number;
                            }[];
                            /** Format: date-time */
                            createdAt: string;
                            /** @enum {string} */
                            state: "generating" | "ready" | "running" | "paused" | "finished" | "joining" | "playing" | "play_paused";
                            at: number;
                            target: number;
                            hasParticipant: boolean;
                            publication: {
                                title: string;
                                description: string;
                                published: boolean;
                                accepting: boolean;
                                /** @default 1 */
                                freePlayerLimit: number;
                                /** @default null */
                                waitlistUrl: string | null;
                                playerList: boolean;
                                instantNpcMultiplier: number;
                                deathJudgment: boolean;
                                /** @enum {string} */
                                combatMode: "pve" | "pvp";
                                respawnEnabled: boolean;
                                deathCriteria: string;
                                /** Format: uuid */
                                deathPlaceId: string | null;
                                nonCombatAreas: {
                                    /** Format: uuid */
                                    rootId: string;
                                    memberPlaceIds: string[];
                                }[];
                                /** @default [] */
                                nonCombatPlaceSeries: string[];
                            };
                            error: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/commands": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        /** @enum {string} */
                        command: "advance";
                        /** @description 管理者が追加する期間。ミリ秒表記で、1日以上かつ1日の整数倍 */
                        duration: number;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** @enum {string} */
                        command: "resume" | "finish";
                    };
                };
            };
            responses: {
                /** @description Default Response */
                202: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            inventoryLimits?: {
                                /** @description 人物の手持ち枠 */
                                carrySlots: number;
                                /** @description 保管庫の標準枠 */
                                storageSlots: number;
                                /** @description バンドルに収められる通常枠の合計。既定は15 */
                                bundleSlots?: number;
                                /** @description 人物が同時に身に付けられる品の数。既定は6 */
                                attachSlots?: number;
                                /** @description 身に付けた品1つが手持ち枠に足せる枠数の上限。既定は15 */
                                attachCarrySlots?: number;
                                /** @description 物品の1枠あたりの標準個数 */
                                unitsPerSlot: number;
                                /** @description 人物の技能枠。既定は50。手持ち枠の有効・無効にかかわらず適用する */
                                skillSlots: number;
                            };
                            inventoryCapacity?: boolean;
                            /** Format: uuid */
                            id: string;
                            prompt: string;
                            playerSettings?: string;
                            startingItems?: {
                                /** @description 物品の呼称 */
                                label: string;
                                /** @description 個数 */
                                count: number;
                                /**
                                 * Format: uuid
                                 * @description 物品の系列ID
                                 */
                                seriesId: string;
                                /** @description 1枠あたりの個数。省くと世界の標準、unlimitedなら何個でも1枠 */
                                unitsPerSlot?: number | "unlimited";
                            }[];
                            needs?: {
                                /**
                                 * Format: uuid
                                 * @description 欲求のID。物品の効果と状態の印が参照する
                                 */
                                id: string;
                                /** @description 欲求の呼称 */
                                label: string;
                                /** @description 発生したときに本人へ残る状態の本文 */
                                text: string;
                                /** @description カウンタの最大値（手番数） */
                                turns: number;
                                /** @description カウンタが残っている間の、発生の上限 */
                                through: number;
                                /** @description カウンタが0になった後の、発生の上限 */
                                throughAtZero: number;
                                /**
                                 * @description 出現個体と召喚個体に、現れた時点で状態を付ける上限
                                 * @default 0
                                 */
                                instantThrough: number;
                            }[];
                            /** Format: date-time */
                            createdAt: string;
                            /** @enum {string} */
                            state: "generating" | "ready" | "running" | "paused" | "finished" | "joining" | "playing" | "play_paused";
                            at: number;
                            target: number;
                            hasParticipant: boolean;
                            publication: {
                                title: string;
                                description: string;
                                published: boolean;
                                accepting: boolean;
                                /** @default 1 */
                                freePlayerLimit: number;
                                /** @default null */
                                waitlistUrl: string | null;
                                playerList: boolean;
                                instantNpcMultiplier: number;
                                deathJudgment: boolean;
                                /** @enum {string} */
                                combatMode: "pve" | "pvp";
                                respawnEnabled: boolean;
                                deathCriteria: string;
                                /** Format: uuid */
                                deathPlaceId: string | null;
                                nonCombatAreas: {
                                    /** Format: uuid */
                                    rootId: string;
                                    memberPlaceIds: string[];
                                }[];
                                /** @default [] */
                                nonCombatPlaceSeries: string[];
                            };
                            error: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/records": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    before?: string;
                    after?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            items: {
                                id: string;
                                at: number;
                                summary: string;
                                continuation: string | null;
                                counts: {
                                    nodes: number;
                                    edges: number;
                                };
                            }[];
                            next: string | null;
                            previous: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/knowledge": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    before?: string;
                    after?: string;
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            viewerId: string;
                            at: number;
                            items: {
                                /** Format: uuid */
                                id: string;
                                /** @enum {string} */
                                kind: "observation" | "interpretation";
                                text: string;
                                characters?: {
                                    /** Format: uuid */
                                    actorId: string;
                                    name: string;
                                    icon: string | null;
                                    count?: number;
                                    /** @enum {boolean} */
                                    instant?: true;
                                }[];
                                from: number;
                                until?: number;
                            }[];
                            next: string | null;
                            previous: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/belongings": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            viewerId: string;
                            items: {
                                label: string;
                                quantity: number;
                                mine: boolean;
                            }[];
                            storages: {
                                /** Format: uuid */
                                id: string;
                                label: string;
                                items: {
                                    label: string;
                                    quantity: number;
                                    mine: boolean;
                                }[];
                            }[];
                            skills: {
                                /** Format: uuid */
                                id: string;
                                text: string;
                                name?: string;
                            }[];
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/partners": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                    before?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            items: {
                                /** Format: uuid */
                                actorId: string;
                                name: string;
                                /** Format: uuid */
                                placeId: string | null;
                                place: string | null;
                            }[];
                            /** Format: uuid */
                            next: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/play": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            /** Format: uuid */
                            viewerId: string;
                            /** Format: uuid */
                            runId: string | null;
                            at: number;
                            /** @enum {string} */
                            state: "ready" | "running" | "paused";
                            error: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/runs/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            /** Format: uuid */
                            viewerId: string;
                            /** Format: uuid */
                            worldId: string;
                            actionText: string;
                            startedAt: number;
                            at: number;
                            /** @enum {string} */
                            state: "ready" | "running" | "paused";
                            error: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/scene": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                    sceneId?: string;
                    view?: "compact";
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            scene: {
                                /** Format: uuid */
                                id: string;
                                /** Format: uuid */
                                requestId: string;
                                /** Format: uuid */
                                viewerId: string;
                                at: number;
                                /** @enum {string} */
                                state: "preparing" | "ready" | "active" | "acting" | "reflecting" | "result" | "paused";
                                synopsis: string | null;
                                synopsisCharacters?: {
                                    /** Format: uuid */
                                    actorId: string;
                                    name: string;
                                    icon: string | null;
                                    count?: number;
                                    /** @enum {boolean} */
                                    instant?: true;
                                }[];
                                result: string | null;
                                resultCharacters?: {
                                    /** Format: uuid */
                                    actorId: string;
                                    name: string;
                                    icon: string | null;
                                    count?: number;
                                    /** @enum {boolean} */
                                    instant?: true;
                                }[];
                                error: string | null;
                                messages: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                    characters?: {
                                        /** Format: uuid */
                                        actorId: string;
                                        name: string;
                                        icon: string | null;
                                        count?: number;
                                        /** @enum {boolean} */
                                        instant?: true;
                                    }[];
                                }[];
                                actions: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                    /** @enum {string} */
                                    state: "running" | "complete" | "boundary";
                                    characters?: {
                                        /** Format: uuid */
                                        actorId: string;
                                        name: string;
                                        icon: string | null;
                                        count?: number;
                                        /** @enum {boolean} */
                                        instant?: true;
                                    }[];
                                }[];
                                recordIds: string[];
                                nextPurpose: string | null;
                                waiting?: {
                                    /** @enum {string} */
                                    kind: "participants" | "npc" | "system";
                                    actors: {
                                        /** Format: uuid */
                                        id: string;
                                        name: string;
                                    }[];
                                    reason: string;
                                    /** Format: date-time */
                                    deadline: string | null;
                                }[];
                                departed?: boolean;
                                waitingFor?: string[];
                                waitingInvitation?: boolean;
                                /** Format: uuid */
                                soloProposal?: string;
                                shared?: {
                                    owner: boolean;
                                    requestIds: string[];
                                    /** @enum {string} */
                                    phase: "selecting" | "inviting" | "settled";
                                    pending: number;
                                    /** Format: date-time */
                                    deadline: string | null;
                                    rounds?: number;
                                    /** @enum {string} */
                                    flow?: "open" | "manual" | "voting" | "rounds" | "inactive" | "closing";
                                };
                            } | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                    sceneId?: string;
                    view?: "compact";
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        /** @enum {string} */
                        command: "prepare";
                        purpose: string;
                        /** @enum {boolean} */
                        shared?: true;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** @enum {string} */
                        command: "invite";
                        /** Format: uuid */
                        invitationId: string;
                        accept: boolean;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** @enum {string} */
                        command: "act";
                        actionText: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** @enum {string} */
                        command: "react";
                        /** Format: uuid */
                        opportunityId: string;
                        actionText: string | null;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** @enum {string} */
                        command: "vote";
                        /** Format: uuid */
                        proposalId: string;
                        continue: boolean;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** @enum {string} */
                        command: "start" | "finish" | "resume" | "leave";
                    };
                };
            };
            responses: {
                /** @description Default Response */
                202: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            scene: {
                                /** Format: uuid */
                                id: string;
                                /** Format: uuid */
                                requestId: string;
                                /** Format: uuid */
                                viewerId: string;
                                at: number;
                                /** @enum {string} */
                                state: "preparing" | "ready" | "active" | "acting" | "reflecting" | "result" | "paused";
                                synopsis: string | null;
                                synopsisCharacters?: {
                                    /** Format: uuid */
                                    actorId: string;
                                    name: string;
                                    icon: string | null;
                                    count?: number;
                                    /** @enum {boolean} */
                                    instant?: true;
                                }[];
                                result: string | null;
                                resultCharacters?: {
                                    /** Format: uuid */
                                    actorId: string;
                                    name: string;
                                    icon: string | null;
                                    count?: number;
                                    /** @enum {boolean} */
                                    instant?: true;
                                }[];
                                error: string | null;
                                messages: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                    characters?: {
                                        /** Format: uuid */
                                        actorId: string;
                                        name: string;
                                        icon: string | null;
                                        count?: number;
                                        /** @enum {boolean} */
                                        instant?: true;
                                    }[];
                                }[];
                                actions: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                    /** @enum {string} */
                                    state: "running" | "complete" | "boundary";
                                    characters?: {
                                        /** Format: uuid */
                                        actorId: string;
                                        name: string;
                                        icon: string | null;
                                        count?: number;
                                        /** @enum {boolean} */
                                        instant?: true;
                                    }[];
                                }[];
                                recordIds: string[];
                                nextPurpose: string | null;
                                waiting?: {
                                    /** @enum {string} */
                                    kind: "participants" | "npc" | "system";
                                    actors: {
                                        /** Format: uuid */
                                        id: string;
                                        name: string;
                                    }[];
                                    reason: string;
                                    /** Format: date-time */
                                    deadline: string | null;
                                }[];
                                departed?: boolean;
                                waitingFor?: string[];
                                waitingInvitation?: boolean;
                                /** Format: uuid */
                                soloProposal?: string;
                                shared?: {
                                    owner: boolean;
                                    requestIds: string[];
                                    /** @enum {string} */
                                    phase: "selecting" | "inviting" | "settled";
                                    pending: number;
                                    /** Format: date-time */
                                    deadline: string | null;
                                    rounds?: number;
                                    /** @enum {string} */
                                    flow?: "open" | "manual" | "voting" | "rounds" | "inactive" | "closing";
                                };
                            } | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/scene/records": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query: {
                    before?: string;
                    after?: string;
                    actorId?: string;
                    sceneId: string;
                    kind: "events" | "actions";
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            viewerId: string;
                            items: {
                                /** Format: uuid */
                                id: string;
                                at: number | null;
                                text: string;
                                /** @enum {string} */
                                kind: "message" | "action";
                                continuation: string | null;
                                characters?: {
                                    /** Format: uuid */
                                    actorId: string;
                                    name: string;
                                    icon: string | null;
                                    count?: number;
                                    /** @enum {boolean} */
                                    instant?: true;
                                }[];
                            }[];
                            next: string | null;
                            previous: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/spectate": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query: {
                    actorId: string;
                    before?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            name: string;
                            scene: {
                                /** Format: uuid */
                                id: string;
                                place?: string;
                                neighbors: {
                                    id: string;
                                    label: string;
                                }[];
                                environment?: {
                                    series: string;
                                    text: string;
                                };
                                entries: {
                                    id: string;
                                    /** Format: date-time */
                                    at?: string;
                                    lines: {
                                        speaker?: string;
                                        text: string;
                                    }[];
                                }[];
                                before: string | null;
                                /** Format: uuid */
                                turnActorId: string | null;
                                /** Format: date-time */
                                turnStartedAt?: string;
                                characters: {
                                    /** Format: uuid */
                                    actorId: string;
                                    name: string;
                                    icon: string | null;
                                    count?: number;
                                    /** @enum {boolean} */
                                    instant?: true;
                                    profile: string[];
                                    states: string[];
                                }[];
                            } | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/place/people": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                    after?: string;
                    view?: "spectate";
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            people: {
                                /** Format: uuid */
                                actorId: string;
                                name: string;
                                icon: string | null;
                                count?: number;
                                /** @enum {boolean} */
                                instant?: true;
                                profile: string[];
                                states: string[];
                            }[];
                            /** Format: uuid */
                            next: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/companion": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query: {
                    actorId?: string;
                    targetId: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            remainingSp: number;
                            needs: {
                                label: string;
                                turns: number;
                                remaining?: number;
                            }[];
                            items: {
                                /** Format: uuid */
                                id: string;
                                label: string;
                                count?: number;
                            }[];
                            skills: {
                                /** Format: uuid */
                                id: string;
                                name?: string;
                                text: string;
                            }[];
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/receiving-slots": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query: {
                    actorId?: string;
                    applicationId: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            slots: {
                                /** @description 保管先の名前。手持ちなら省く */
                                storage?: string;
                                free: number | null;
                                needed: number | null;
                            }[];
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/session": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                    sceneId?: string;
                    view?: "wait" | "joins" | "screen";
                    after?: string;
                    before?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            [key: string]: unknown;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                    expectedSp?: number;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        template: string;
                        picks: {
                            [key: string]: string;
                        };
                        evidence: string[];
                        direct?: {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "apply";
                            /**
                             * Format: uuid
                             * @description 本人が今回使う公開中の拡張法則ID。未指定なら通常の申請
                             */
                            lawId?: string;
                            /**
                             * Format: uuid
                             * @description 確認した内容の改訂を検出する値。旧版の指定には使えない
                             */
                            lawRevision?: string;
                            action: {
                                /** @enum {string} */
                                type: "summon";
                                /** Format: uuid */
                                itemId: string;
                            } | {
                                /** @enum {string} */
                                type: "direct";
                                text: string;
                                operations: ({
                                    /** @enum {string} */
                                    type: "locate";
                                    /** Format: uuid */
                                    subjectId: string;
                                    text: string;
                                    aboutIds: string[];
                                    /**
                                     * Format: uuid
                                     * @description 直接滞在する具体的な場所。複数の場所を参照するときに指定する
                                     */
                                    directPlaceId?: string;
                                } | {
                                    /** @enum {string} */
                                    type: "move";
                                    /** Format: uuid */
                                    item: string;
                                    /**
                                     * Format: uuid
                                     * @description 今持っている存在。所在が未記録ならnull
                                     */
                                    from: string | null;
                                    /** Format: uuid */
                                    to: string;
                                    /** @description 対象にする個数。2個以上ある物品では必須で、全部なら今の個数を書く。一部なら、その個数を別の物品として分ける */
                                    count?: number;
                                    /**
                                     * Format: uuid
                                     * @description 同じ持ち主のもとにある、呼称と中身が同じ別の品のID。指定すると、品をその品の個数に足して1つにまとめる。fromとtoには今の持ち主を書く。個数のない品は1個と数える
                                     */
                                    into?: string;
                                    /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                    basis: string;
                                } | {
                                    /** @enum {string} */
                                    type: "revoke";
                                    /** Format: uuid */
                                    person: string;
                                    /** Format: uuid */
                                    storage: string;
                                } | {
                                    /** @enum {string} */
                                    type: "consume";
                                    /** @description 未確定のときだけ照合する消費効果の案。現在地を使うときは申請ごとに指定する */
                                    use?: {
                                        /** @description 満たす欲求のID */
                                        satisfies: string[];
                                        /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                        restore?: {
                                            [key: string]: number;
                                        };
                                        buff?: {
                                            /** @description 消費した本人に残る状態の本文 */
                                            text: string;
                                            /** @description 状態が続く手番数 */
                                            turns: number;
                                        };
                                        /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                        leaves?: string;
                                    };
                                    /**
                                     * Format: uuid
                                     * @description 物品または技能のID。onSelfなら現在地のIDも指定でき、泉や水瓶の水など、そこに備わるものをその場で飲み食いする。場所は減らない
                                     */
                                    id: string;
                                    /** @description 減らす個数。2個以上ある物品では省けず、全部なら今の個数を書く */
                                    count?: number;
                                    /** @description 食べる・飲むなど、消費した物品を本人に作用させる。作用しない物品なら申請を断り、物品は減らない */
                                    onSelf?: boolean;
                                    /** @description 使わずに捨てる。効果も残る品も出さずに無くす。手に持つ品、今いる自分の保管先の品、本人の技能が対象。onSelfとは併用できない */
                                    discard?: boolean;
                                })[];
                                /** @description 対面交換の代価。品を渡す側と代価を払う側のどちらの本人も申請でき、もう一方の承認後に品と代価が同時に移る */
                                payment?: {
                                    /**
                                     * Format: uuid
                                     * @description 代価の系列ID
                                     */
                                    seriesId: string;
                                    /** @description 双方に示す代価の呼称 */
                                    label: string;
                                    /**
                                     * Format: uuid
                                     * @description 代価を払う人物。operationsのmoveで品を受け取る側
                                     */
                                    from: string;
                                    /**
                                     * Format: uuid
                                     * @description 代価を受け取る人物。operationsのmoveで品を渡す側
                                     */
                                    to: string;
                                    count: number;
                                    /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                    basis: string;
                                };
                                /** Format: date-time */
                                deferredUntil?: string;
                                stealth?: boolean;
                                departAloneOnTimeout?: boolean;
                            } | {
                                /** @enum {string} */
                                type: "generate";
                                plans: {
                                    text: string;
                                    /** @description 現在地の説明を変える場合の状態の関係IDと改訂後の全文 */
                                    revisions?: {
                                        /** Format: uuid */
                                        id: string;
                                        text: string;
                                    }[];
                                    /** @description 経験に残したい今回の工程。本文で試みる手段だけを短く書く */
                                    method?: string;
                                    aids?: {
                                        /**
                                         * Format: uuid
                                         * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                         */
                                        id: string;
                                        /**
                                         * @description 使用時はused、成功時だけならsuccess
                                         * @enum {string}
                                         */
                                        when: "used" | "success";
                                        /** @description 品に残る変化。状態を終えるときは省く */
                                        text?: string;
                                    }[];
                                    /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                                    materials?: {
                                        /** Format: uuid */
                                        id: string;
                                        count?: number;
                                        /**
                                         * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                         * @enum {string}
                                         */
                                        purpose?: "payment" | "medium" | "source";
                                        /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                        leaves?: string | null;
                                    }[];
                                    /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                    fumble?: {
                                        text: string;
                                        minutes?: number;
                                        release?: string;
                                    };
                                    /**
                                     * @description craftは通常製作。supplyは現在地からの取り分けが0 SPで成立するときだけ実行する。省略すると自動判定。品を作る操作だけの案に指定する
                                     * @enum {string}
                                     */
                                    intent?: "craft" | "supply";
                                    /** @description この案で成立させる操作。分解して部品を取り出すなど、一つの行為で複数の物を作るときは配列に並べる。案ごとに一回だけ判定し、成功すると全部成立して材料も一度だけ減る */
                                    operation: ({
                                        /** @enum {string} */
                                        type: "create";
                                        label: string;
                                        /** @description 召喚石として成立する場合、呼び出せる個体の呼称 */
                                        summons?: string;
                                        /** @description 完成品を消費したときに本人に生じる変化の案 */
                                        use?: {
                                            /** @description 満たす欲求のID */
                                            satisfies: string[];
                                            /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                            restore?: {
                                                [key: string]: number;
                                            };
                                            buff?: {
                                                /** @description 消費した本人に残る状態の本文 */
                                                text: string;
                                                /** @description 状態が続く手番数 */
                                                turns: number;
                                            };
                                            /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                            leaves?: string;
                                        };
                                        /** @description 身に付けると手持ちに加わる枠数の案 */
                                        carrySlots?: number;
                                        /** @description 個数。数えないまとまりなら省く */
                                        count?: number;
                                        /**
                                         * Format: uuid
                                         * @description 物品を持つ存在。持つ存在の物になる
                                         */
                                        holder: string;
                                        /** @description この物品が成立した根拠。初期設定、または成立した出来事の内容。手紙・掲示・帳面など文字を書いた物品では、書いた本文そのものを書く。この文が物品の文面になり、持つ人と、物品が置かれた場所にいる人が読める */
                                        basis: string;
                                    } | {
                                        /** @enum {string} */
                                        type: "grant";
                                        /** Format: uuid */
                                        person: string;
                                        /** Format: uuid */
                                        storage: string;
                                        /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                        basis: string;
                                        /** @description 初めて登録する保管先の希望枠数。既存の枠数は変更しない */
                                        limitSlots?: number;
                                    } | {
                                        /** @enum {string} */
                                        type: "learn";
                                        /** Format: uuid */
                                        person: string;
                                        text: string;
                                        /** @description 技能の呼び名。成功時に名前欄へ入る。省くと名前欄は空 */
                                        name?: string;
                                        /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                        basis: string;
                                        /** @description 成功時に消費する本人の習得済み技能ID。1件で発展、複数で統合できる */
                                        consumeSkillIds?: string[];
                                    }) | ({
                                        /** @enum {string} */
                                        type: "create";
                                        label: string;
                                        /** @description 召喚石として成立する場合、呼び出せる個体の呼称 */
                                        summons?: string;
                                        /** @description 完成品を消費したときに本人に生じる変化の案 */
                                        use?: {
                                            /** @description 満たす欲求のID */
                                            satisfies: string[];
                                            /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                            restore?: {
                                                [key: string]: number;
                                            };
                                            buff?: {
                                                /** @description 消費した本人に残る状態の本文 */
                                                text: string;
                                                /** @description 状態が続く手番数 */
                                                turns: number;
                                            };
                                            /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                            leaves?: string;
                                        };
                                        /** @description 身に付けると手持ちに加わる枠数の案 */
                                        carrySlots?: number;
                                        /** @description 個数。数えないまとまりなら省く */
                                        count?: number;
                                        /**
                                         * Format: uuid
                                         * @description 物品を持つ存在。持つ存在の物になる
                                         */
                                        holder: string;
                                        /** @description この物品が成立した根拠。初期設定、または成立した出来事の内容。手紙・掲示・帳面など文字を書いた物品では、書いた本文そのものを書く。この文が物品の文面になり、持つ人と、物品が置かれた場所にいる人が読める */
                                        basis: string;
                                    } | {
                                        /** @enum {string} */
                                        type: "grant";
                                        /** Format: uuid */
                                        person: string;
                                        /** Format: uuid */
                                        storage: string;
                                        /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                        basis: string;
                                        /** @description 初めて登録する保管先の希望枠数。既存の枠数は変更しない */
                                        limitSlots?: number;
                                    } | {
                                        /** @enum {string} */
                                        type: "learn";
                                        /** Format: uuid */
                                        person: string;
                                        text: string;
                                        /** @description 技能の呼び名。成功時に名前欄へ入る。省くと名前欄は空 */
                                        name?: string;
                                        /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                        basis: string;
                                        /** @description 成功時に消費する本人の習得済み技能ID。1件で発展、複数で統合できる */
                                        consumeSkillIds?: string[];
                                    })[];
                                }[];
                                /** @description 物品のcreateだけの申請、技能の習得・発展の申請、状態の申請にかける実時間（分）。360分（6時間）まで。成功すると物品・技能・状態はこの時間の後に成立する。60分以上か、requirementsを付けた申請は、ダイスを2回振って低い方の出目を使う */
                                waitMinutes?: number;
                                /** @description 成立の条件を文で書く（例「本人が山頂に着いたら」「鍵を手に入れたら」）。対応する式をwhenConditionに添える。Jevで照合できないときは抽選前に差し戻す */
                                when?: string;
                                whenCondition?: components["schemas"]["WorldConditionExpressionInput"];
                                /** @description 成立に必要な品の呼称と個数。8件まで。現地にいる人が provide で同じ呼称の品を出し、そろうと成立して消費される。by:"action" を付けた要件には行動の呼び名と回数（20回まで）を書く。Jevで照合した行動に成功すると要件1件だけを1回進める */
                                requirements?: {
                                    label: string;
                                    count: number;
                                    /** @enum {string} */
                                    by?: "action";
                                }[];
                                /** @description waitMinutes・when・requirementsで後から成立するとき、その時点で続いている必要のある関係ID（状態・所持・所在）。終わっていれば成立しない。8件まで */
                                premises?: string[];
                                /** @description 依頼の報酬（ADR-190）。growthと一緒に指定する。itemIdは本人の手持ちか、今いる場所の本人の保管先にある品、countは行動1回・品1個あたりに払う個数。予約が立つと、1回あたりの個数×全段の要件の合計が取り置かれる。依頼主以外の人の行動が数えられるたび、品が納められるたびに、その人へ払う。納められた品は報酬を取り置いた所に入り、消費されない。依頼を出した場所にいる人の申請では、対象が何であっても候補に載る。払わなかった分は、成立・取りやめ・取り下げで取り置きが解ける。他の人物を対象にした申請には付けられない */
                                reward?: {
                                    /** Format: uuid */
                                    itemId: string;
                                    count: number;
                                };
                                stages?: {
                                    outcome: {
                                        /** @enum {string} */
                                        kind: "state" | "skill" | "profile" | "item";
                                        text: string;
                                        count?: number;
                                    };
                                    /** @default [] */
                                    needs?: {
                                        label: string;
                                        count: number;
                                        /** @enum {string} */
                                        by?: "action";
                                    }[];
                                    /** @default 0 */
                                    waitMinutes?: number;
                                    when?: {
                                        text: string;
                                        expression: components["schemas"]["WorldConditionExpressionInput"];
                                    };
                                }[];
                                /**
                                 * @description 多段の予約（ADR-190）。技能の習得か物品の製作の1案に付ける。案のtextに始める行為、操作に身に付く技能かできあがる品、stagesに2〜4段の要件と成果を書く。物を育てて品を得るときは、その物を対象にしたstateのgrowthを使う。waitMinutes・when・requirements・premisesとは一緒に指定できない
                                 * @enum {boolean}
                                 */
                                growth?: true;
                            } | {
                                /** @enum {string} */
                                type: "generate";
                                placeItem: {
                                    /**
                                     * Format: uuid
                                     * @description 現在地の説明を指す状態の関係ID
                                     */
                                    relationId: string;
                                    /** @description 描写のどの物を何に使いたいか */
                                    text: string;
                                    /**
                                     * Format: uuid
                                     * @description 対応する現物がすでに分かる場合の物品ID
                                     */
                                    itemId?: string;
                                    /** @description 初めて特定する物を区別できる現在の説明の連続した原文 */
                                    quote?: string;
                                    /** @description 初めて特定する現物の呼称 */
                                    label?: string;
                                    /** @description その物の記述だけを除く必要がある場合の改訂後の説明全文 */
                                    revision?: string;
                                };
                            } | {
                                /** @enum {string} */
                                type: "rename";
                                /** Format: uuid */
                                targetId: string;
                                name: string;
                            } | {
                                /** @enum {string} */
                                type: "clarify";
                                /** Format: uuid */
                                targetId: string;
                                text: string;
                                /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                basis?: string;
                            } | {
                                /** @enum {string} */
                                type: "interpret";
                                /** Format: uuid */
                                targetId: string;
                                text: string;
                            } | {
                                /** @enum {string} */
                                type: "revise-memo";
                                /** Format: uuid */
                                targetId: string;
                                text: string;
                                /** Format: date-time */
                                deferredUntil?: string;
                            } | {
                                /** @enum {string} */
                                type: "increase-count";
                                /** Format: uuid */
                                itemId: string;
                                count: number;
                                text: string;
                                /** @description 現在地の説明を変える場合の状態の関係IDと改訂後の全文 */
                                revisions?: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                }[];
                                /** @description 経験に残したい今回の工程。本文で試みる手段だけを短く書く */
                                method?: string;
                                aids?: {
                                    /**
                                     * Format: uuid
                                     * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                     */
                                    id: string;
                                    /**
                                     * @description 使用時はused、成功時だけならsuccess
                                     * @enum {string}
                                     */
                                    when: "used" | "success";
                                    /** @description 品に残る変化。状態を終えるときは省く */
                                    text?: string;
                                }[];
                                /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                                materials?: {
                                    /** Format: uuid */
                                    id: string;
                                    count?: number;
                                    /**
                                     * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                     * @enum {string}
                                     */
                                    purpose?: "payment" | "medium" | "source";
                                    /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                    leaves?: string | null;
                                }[];
                                /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                fumble?: {
                                    text: string;
                                    minutes?: number;
                                    release?: string;
                                };
                            } | {
                                /** @enum {string} */
                                type: "attach";
                                /** Format: uuid */
                                itemId: string;
                                /** @description この品で増える手持ち枠数の案。未確定のときだけ照合する。入れ物でない品は0 */
                                carrySlots?: number;
                            } | {
                                /** @enum {string} */
                                type: "detach";
                                /** Format: uuid */
                                stateId: string;
                            } | {
                                /** @enum {string} */
                                type: "share-storage";
                                /** Format: uuid */
                                person: string;
                                /** Format: uuid */
                                storage: string;
                                /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                basis: string;
                            } | {
                                /** @enum {string} */
                                type: "state";
                                /** @description 状態を付ける・終える対象。同じ場所の複数人に一度に作用するときは配列に並べる。判定は1回で、成功すると承認した人それぞれに反映する */
                                targetId: string | string[];
                                text: string;
                                description: string;
                                /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                                performed?: string;
                                effects?: {
                                    /** Format: uuid */
                                    targetId: string;
                                    /** @description 対象に残る状態。何も残らないときは空配列 */
                                    states: {
                                        text: string;
                                        /** @description 持続時間（分）。自然終了しない場合はnull */
                                        minutes?: number | null;
                                        release?: string;
                                        commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                        while?: components["schemas"]["WorldConditionExpressionInput"];
                                    }[];
                                    /** @description その対象から消える状態の関係ID */
                                    endStateIds?: string[];
                                }[];
                                /** Format: uuid */
                                stateId?: string;
                                /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                                materials?: {
                                    /** Format: uuid */
                                    id: string;
                                    count?: number;
                                }[];
                                /** Format: uuid */
                                attachedItemId?: string;
                                minutes?: number;
                                /** @enum {boolean} */
                                affectsMovement?: true;
                                commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                /** @enum {string} */
                                feature?: "vehicle";
                                /** @description 物品のcreateだけの申請、技能の習得・発展の申請、状態の申請にかける実時間（分）。360分（6時間）まで。成功すると物品・技能・状態はこの時間の後に成立する。60分以上か、requirementsを付けた申請は、ダイスを2回振って低い方の出目を使う */
                                waitMinutes?: number;
                                /** @description 成立の条件を文で書く（例「本人が山頂に着いたら」「鍵を手に入れたら」）。対応する式をwhenConditionに添える。Jevで照合できないときは抽選前に差し戻す */
                                when?: string;
                                whenCondition?: components["schemas"]["WorldConditionExpressionInput"];
                                /** @description 成立に必要な品の呼称と個数。8件まで。現地にいる人が provide で同じ呼称の品を出し、そろうと成立して消費される。by:"action" を付けた要件には行動の呼び名と回数（20回まで）を書く。Jevで照合した行動に成功すると要件1件だけを1回進める */
                                requirements?: {
                                    label: string;
                                    count: number;
                                    /** @enum {string} */
                                    by?: "action";
                                }[];
                                /** @description waitMinutes・when・requirementsで後から成立するとき、その時点で続いている必要のある関係ID（状態・所持・所在）。終わっていれば成立しない。8件まで */
                                premises?: string[];
                                /** @description 依頼の報酬（ADR-190）。growthと一緒に指定する。itemIdは本人の手持ちか、今いる場所の本人の保管先にある品、countは行動1回・品1個あたりに払う個数。予約が立つと、1回あたりの個数×全段の要件の合計が取り置かれる。依頼主以外の人の行動が数えられるたび、品が納められるたびに、その人へ払う。納められた品は報酬を取り置いた所に入り、消費されない。依頼を出した場所にいる人の申請では、対象が何であっても候補に載る。払わなかった分は、成立・取りやめ・取り下げで取り置きが解ける。他の人物を対象にした申請には付けられない */
                                reward?: {
                                    /** Format: uuid */
                                    itemId: string;
                                    count: number;
                                };
                                stages?: {
                                    outcome: {
                                        /** @enum {string} */
                                        kind: "state" | "skill" | "profile" | "item";
                                        text: string;
                                        count?: number;
                                    };
                                    /** @default [] */
                                    needs?: {
                                        label: string;
                                        count: number;
                                        /** @enum {string} */
                                        by?: "action";
                                    }[];
                                    /** @default 0 */
                                    waitMinutes?: number;
                                    when?: {
                                        text: string;
                                        expression: components["schemas"]["WorldConditionExpressionInput"];
                                    };
                                }[];
                                /**
                                 * @description 多段の予約（ADR-190）。対象を1つ（物、場所、本人、他の登録済みの人物）指定し、textに始める行為、descriptionに育った先の望み、stagesに2〜4段の要件と成果を書く。Jevが照合した行動は誰の申請でも成功時に数える。profileを付けると、望みをプロフィールの項目として育てる。他の人物を対象にすると、その人物が受領で承認したときに予約になる。1つの対象に3件まで。waitMinutes・when・requirements・premises・stateId・minutes・付着・乗り物とは一緒に指定できない
                                 * @enum {boolean}
                                 */
                                growth?: true;
                                /**
                                 * @description 成立した状態を対象の人物のプロフィールの項目として記録する。waitMinutes・when・requirementsのどれかを付けた申請に指定する。他の人物を対象にすると、その人物が受領で承認したときに予約になる。stateIdにプロフィールの項目を指定した置き換えは、指定しなくてもプロフィールとして記録する。1人8件まで
                                 * @enum {boolean}
                                 */
                                profile?: true;
                            } | {
                                /** @enum {string} */
                                type: "state";
                                /** @enum {string} */
                                operation: "end";
                                /** @description 状態を付ける・終える対象。同じ場所の複数人に一度に作用するときは配列に並べる。判定は1回で、成功すると承認した人それぞれに反映する */
                                targetId: string | string[];
                                text: string;
                                endStateIds: string[];
                                description?: string;
                            } | {
                                /** @enum {string} */
                                type: "record-observation";
                                /** Format: uuid */
                                observationId: string;
                                participants?: string[];
                            } | {
                                /** @enum {string} */
                                type: "oppose";
                                text: string;
                                /** @description 対抗の相手。1回の行動で複数の相手に、または同じ相手に続けて働きかけるときは配列に並べる（合計5件まで）。同じIDを並べた数が、その相手へ働きかける回数になる。判定は1回で、並べた数が多いほど厳しくなる */
                                targetId: string | string[];
                                description: string;
                                revisions?: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                }[];
                                /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                                performed?: string;
                                failed?: string;
                                anonymous?: string;
                                effects?: {
                                    /** Format: uuid */
                                    targetId: string;
                                    /** @description 対象に残る状態。何も残らないときは空配列 */
                                    states: {
                                        text: string;
                                        /** @description 持続時間（分）。自然終了しない場合はnull */
                                        minutes?: number | null;
                                        release?: string;
                                        commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                        while?: components["schemas"]["WorldConditionExpressionInput"];
                                    }[];
                                    /** @description その対象から消える状態の関係ID */
                                    endStateIds?: string[];
                                    /** @description 相手に傷を与える試み。残る傷は states に書く。相手が倒れるかは、相手に付いた不利な状態の数で決まる */
                                    damage?: boolean;
                                    separate?: number;
                                    stays?: boolean;
                                    /** Format: uuid */
                                    placeId?: string;
                                    placeName?: string;
                                }[];
                                aids?: {
                                    /**
                                     * Format: uuid
                                     * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                     */
                                    id: string;
                                    /**
                                     * @description 使用時はused、成功時だけならsuccess
                                     * @enum {string}
                                     */
                                    when: "used" | "success";
                                    /** @description 品に残る変化。状態を終えるときは省く */
                                    text?: string;
                                }[];
                                /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                                materials?: {
                                    /** Format: uuid */
                                    id: string;
                                    count?: number;
                                    /**
                                     * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                     * @enum {string}
                                     */
                                    purpose?: "payment" | "medium" | "source";
                                    /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                    leaves?: string | null;
                                }[];
                                /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                fumble?: {
                                    text: string;
                                    minutes?: number;
                                    release?: string;
                                };
                                /** Format: uuid */
                                replacesStateId?: string;
                            } | {
                                /** @enum {string} */
                                type: "law";
                                text: string;
                                /** @description 法則の枠の名前と、選んだID */
                                picks: {
                                    [key: string]: string;
                                };
                                /**
                                 * @description 法則がfreeのときに付ける。SPを使わず抽選もしない
                                 * @enum {boolean}
                                 */
                                free?: true;
                            } | {
                                /** @enum {string} */
                                type: "remove-place-item";
                                revisions?: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                }[];
                                text: string;
                                /** Format: uuid */
                                placeId: string;
                                /** Format: uuid */
                                itemId: string;
                                /** @description 減らす個数。省くと全部 */
                                count?: number;
                            } | {
                                /** @enum {string} */
                                type: "seize";
                                text: string;
                                revisions?: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                }[];
                                /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                                performed?: string;
                                failed?: string;
                                anonymous?: string;
                                effects?: {
                                    /** Format: uuid */
                                    targetId: string;
                                    /** @description 対象に残る状態。何も残らないときは空配列 */
                                    states: {
                                        text: string;
                                        /** @description 持続時間（分）。自然終了しない場合はnull */
                                        minutes?: number | null;
                                        release?: string;
                                        commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                        while?: components["schemas"]["WorldConditionExpressionInput"];
                                    }[];
                                    /** @description その対象から消える状態の関係ID */
                                    endStateIds?: string[];
                                    /** @description 相手に傷を与える試み。残る傷は states に書く。相手が倒れるかは、相手に付いた不利な状態の数で決まる */
                                    damage?: boolean;
                                    separate?: number;
                                    stays?: boolean;
                                    /** Format: uuid */
                                    placeId?: string;
                                    placeName?: string;
                                }[];
                                aids?: {
                                    /**
                                     * Format: uuid
                                     * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                     */
                                    id: string;
                                    /**
                                     * @description 使用時はused、成功時だけならsuccess
                                     * @enum {string}
                                     */
                                    when: "used" | "success";
                                    /** @description 品に残る変化。状態を終えるときは省く */
                                    text?: string;
                                }[];
                                /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                                materials?: {
                                    /** Format: uuid */
                                    id: string;
                                    count?: number;
                                    /**
                                     * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                     * @enum {string}
                                     */
                                    purpose?: "payment" | "medium" | "source";
                                    /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                    leaves?: string | null;
                                }[];
                                /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                fumble?: {
                                    text: string;
                                    minutes?: number;
                                    release?: string;
                                };
                                operation: {
                                    /** @enum {string} */
                                    type: "move";
                                    /** Format: uuid */
                                    item: string;
                                    /** Format: uuid */
                                    from: string;
                                    /** Format: uuid */
                                    to: string;
                                    /** @description 対象にする個数。2個以上ある物品では必須で、全部なら今の個数を書く。一部なら、その個数を別の物品として分ける */
                                    count?: number;
                                    /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                    basis: string;
                                };
                                stealth?: boolean;
                            };
                            /** @description 予約のID（pendingStatesのreservationId）と要件の番号（index）で、進める要件を1件に絞る。指定しなければ、Jevが行動に最も合うと判断した1件が対象。同点なら候補順で選ぶ。要件に合う行動がダイス判定に成功したときだけ1回と数える。数えたかどうかと理由はadvanced.messageに出る。状態、1案の製作・習得・取り寄せに指定でき、when・requirementsを付けた申請には指定できない */
                            advances?: {
                                /** Format: uuid */
                                reservationId: string;
                                requirement: number;
                            };
                            expectedSp: number;
                            dependencies: {
                                key: string;
                                version: number;
                            }[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "observe";
                            /** Format: uuid */
                            targetId?: string;
                            text?: string;
                            /**
                             * @description 読む記録の種類。省くと、対象にある記録をすべて読む
                             * @enum {string}
                             */
                            record?: "description" | "states" | "items";
                            query?: {
                                /** @enum {string} */
                                kind: "surroundings";
                                /** Format: uuid */
                                vehicleAfter?: string;
                                /** Format: uuid */
                                passengerAfter?: string;
                            } | {
                                /** @enum {string} */
                                kind: "self";
                            } | {
                                /** @enum {string} */
                                kind: "subject";
                                /** Format: uuid */
                                targetId: string;
                            } | {
                                /** @enum {string} */
                                kind: "seek";
                            };
                            dependencies: {
                                key: string;
                                version: number;
                            }[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            /** Format: uuid */
                            targetId: string;
                            /** @enum {string} */
                            command: "draw-table-edit";
                            fromPublished?: boolean;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            /** Format: uuid */
                            targetId: string;
                            /** @enum {string} */
                            command: "draw-table-show";
                            /** @enum {string} */
                            view: "draft" | "published";
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            /** Format: uuid */
                            targetId: string;
                            revision: number;
                            /** @enum {string} */
                            command: "draw-table-settings";
                            description: string;
                            price: {
                                /**
                                 * Format: uuid
                                 * @description 代価を受け取る保管先。省くと、持っていれば引ける条件になり、品は渡さない
                                 */
                                storageId?: string;
                                /** Format: uuid */
                                paymentSeriesId: string;
                                paymentLabel: string;
                                count: number;
                            } | null;
                            /** @description 在庫の景品の残りがこの回数分以下になった抽選で、管理者へお知らせを送る。省くと送らない */
                            lowStock?: number;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            /** Format: uuid */
                            targetId: string;
                            revision: number;
                            /** @enum {string} */
                            command: "draw-table-put";
                            /** Format: uuid */
                            entryId?: string;
                            weight?: number;
                            result: {
                                /** @enum {string} */
                                kind: "item";
                                label: string;
                                /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                                summons?: string;
                            } | {
                                /** @enum {string} */
                                kind: "skill";
                                text: string;
                            } | {
                                /** @enum {string} */
                                kind: "message";
                                text: string;
                            } | {
                                /** @enum {string} */
                                kind: "stock";
                                /** Format: uuid */
                                storageId: string;
                                /** Format: uuid */
                                itemId: string;
                                count: number;
                            };
                            /** @description 当たった後に景品を得るための試み。指定すると、当たった人の技能と持ち物を材料にダイスを振り、成功したときだけ景品を渡す */
                            attempt?: string;
                            /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                            fumble?: {
                                text: string;
                                minutes?: number;
                                release?: string;
                            };
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            /** Format: uuid */
                            targetId: string;
                            revision: number;
                            /** @enum {string} */
                            command: "draw-table-remove";
                            /** Format: uuid */
                            entryId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            /** Format: uuid */
                            targetId: string;
                            revision: number;
                            /** @enum {string} */
                            command: "draw-table-publish";
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "storage-list";
                            /** Format: uuid */
                            after?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** Format: uuid */
                            storageId: string;
                            /** @enum {string} */
                            command: "storage-post";
                            /**
                             * Format: uuid
                             * @description 保管先の中の品（登録者だけ）か、手元の品（保管先へ移して預ける）
                             */
                            itemId: string;
                            allocations: {
                                count: number;
                                /** Format: uuid */
                                recipientId?: string;
                            }[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** Format: uuid */
                            storageId: string;
                            /** @enum {string} */
                            command: "storage-offers";
                            /** Format: uuid */
                            after?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** Format: uuid */
                            storageId: string;
                            /** @enum {string} */
                            command: "storage-claim";
                            /** Format: uuid */
                            allocationId: string;
                            count: number;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** Format: uuid */
                            storageId: string;
                            /** @enum {string} */
                            command: "storage-withdraw";
                            /** Format: uuid */
                            allocationId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** Format: uuid */
                            storageId: string;
                            /** @enum {string} */
                            command: "storage-history";
                            /** Format: uuid */
                            after?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** Format: uuid */
                            storageId: string;
                            /** @enum {string} */
                            command: "storage-relocate";
                            /** Format: uuid */
                            placeId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "blueprint-templates";
                            /** Format: uuid */
                            after?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "blueprint-propose";
                            plan: {
                                /** Format: uuid */
                                templateId: string;
                                /** Format: uuid */
                                placeId: string;
                                /** Format: uuid */
                                keeperId: string;
                                description: string;
                                /** @description 建屋か保管先を設置する設計図で、規模と用途に見合う希望の保管枠数 */
                                storageLimitSlots?: number;
                                product?: {
                                    /** @description 完成品の名前。labelSourceId を指定するときは省く */
                                    label?: string;
                                    /**
                                     * Format: uuid
                                     * @description 完成時に名前を1件引く固定表を持つ対象。自分が管理し、候補が物品だけで代価のない公開済みの表に限る
                                     */
                                    labelSourceId?: string;
                                    /**
                                     * Format: uuid
                                     * @description 完成品に同じ抽選を付ける元の対象。自分が管理する公開済みの固定表に限る
                                     */
                                    drawSourceId?: string;
                                };
                                building?: {
                                    label: string;
                                    materials?: {
                                        label: string;
                                        count: number;
                                        /** @enum {string} */
                                        usage: "consume" | "tool";
                                    }[];
                                };
                                shop?: {
                                    stock: {
                                        /** Format: uuid */
                                        itemId: string;
                                        count: number;
                                        /**
                                         * Format: uuid
                                         * @description 代価の系列ID。省くと、系列によらずpaymentLabelに合う品を代価に受ける（ADR-191）
                                         */
                                        paymentSeriesId?: string;
                                        paymentLabel: string;
                                        paymentCount: number;
                                        text: string;
                                        stockCount: number;
                                    }[];
                                };
                            };
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "blueprint-list";
                            /** Format: uuid */
                            after?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "blueprint-show";
                            /** Format: uuid */
                            questId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "blueprint-consent";
                            /** Format: uuid */
                            questId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "blueprint-start";
                            /** Format: uuid */
                            questId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "provide";
                            /**
                             * Format: uuid
                             * @description 材料を集めている予約（設計図の段階か状態）
                             */
                            reservationId: string;
                            requirement: number;
                            /** Format: uuid */
                            itemId: string;
                            count: number;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "blueprint-cancel";
                            /** Format: uuid */
                            questId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "home-set";
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "base-configure";
                            /**
                             * Format: uuid
                             * @description 本人が保管先に登録した場所か、設置した家具
                             */
                            placeId: string;
                            /**
                             * @description openは誰でも、invitedは許可した人物と登録者だけが入れて、預けられる
                             * @enum {string}
                             */
                            access?: "open" | "invited";
                            /** @description この場所に直接いられる人数。nullで上限をなくす。場所だけ */
                            capacity?: number | null;
                            /** @description 外から入るたびに払わせる系列品と個数。nullでなくす。場所だけ */
                            fee?: {
                                /**
                                 * Format: uuid
                                 * @description 入場料にする系列品。本人の手持ちから選ぶ
                                 */
                                itemId: string;
                                count: number;
                                /** @description trueなら、持っていれば入れて、品は引かない */
                                keep?: boolean;
                            } | null;
                            /** @description 登録者以外が預けられる宛先。publicは誰でも、addressedは指定した人物だけが受け取れる。空にすると預けられない */
                            pickup?: ("public" | "addressed")[];
                            /** @description trueなら、登録者以外も、この場所にいる間、ここに置かれた品を自分のために使える。持ち出しはできない。場所だけ */
                            consume?: boolean;
                            /** @description 入れて、預けられる人物の一覧。指定すると置き換わる */
                            allow?: string[];
                            /** @description 出入りと預け入れを禁じる人物の一覧。指定すると置き換わる */
                            ban?: string[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "vehicle-request-control";
                            /** Format: uuid */
                            vehicleId: string;
                            oppose?: boolean;
                            /** Format: uuid */
                            applicationId?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "vehicle-board";
                            /** Format: uuid */
                            vehicleId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "vehicle-leave";
                            /** Format: uuid */
                            vehicleId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "vehicle-travel";
                            /** Format: uuid */
                            vehicleId: string;
                            /** Format: uuid */
                            destinationId: string;
                        } | {
                            text: string;
                            effect?: {
                                revisions?: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                }[];
                                /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                                performed?: string;
                                failed?: string;
                                anonymous?: string;
                                effects?: {
                                    /** Format: uuid */
                                    targetId: string;
                                    /** @description 対象に残る状態。何も残らないときは空配列 */
                                    states: {
                                        text: string;
                                        /** @description 持続時間（分）。自然終了しない場合はnull */
                                        minutes?: number | null;
                                        release?: string;
                                        commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                        while?: components["schemas"]["WorldConditionExpressionInput"];
                                    }[];
                                    /** @description その対象から消える状態の関係ID */
                                    endStateIds?: string[];
                                    /** @description 相手に傷を与える試み。残る傷は states に書く。相手が倒れるかは、相手に付いた不利な状態の数で決まる */
                                    damage?: boolean;
                                    separate?: number;
                                    stays?: boolean;
                                    /** Format: uuid */
                                    placeId?: string;
                                    placeName?: string;
                                }[];
                                aids?: {
                                    /**
                                     * Format: uuid
                                     * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                     */
                                    id: string;
                                    /**
                                     * @description 使用時はused、成功時だけならsuccess
                                     * @enum {string}
                                     */
                                    when: "used" | "success";
                                    /** @description 品に残る変化。状態を終えるときは省く */
                                    text?: string;
                                }[];
                                /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                                materials?: {
                                    /** Format: uuid */
                                    id: string;
                                    count?: number;
                                    /**
                                     * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                     * @enum {string}
                                     */
                                    purpose?: "payment" | "medium" | "source";
                                    /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                    leaves?: string | null;
                                }[];
                                /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                fumble?: {
                                    text: string;
                                    minutes?: number;
                                    release?: string;
                                };
                                /** @description その場の存在、または同席している出現個体のID。複数に働きかけるときは配列 */
                                targetId: string | string[];
                                /** @description 後から対象を調べて観察できる状態 */
                                state: string;
                                /**
                                 * Format: uuid
                                 * @description 同じ性質について置き換える既存状態のID
                                 */
                                replacesStateId?: string;
                            };
                            departs?: boolean;
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "npc-action";
                            /** Format: uuid */
                            npcId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "start";
                            /**
                             * Format: uuid
                             * @description 掲示板で受注する依頼のID
                             */
                            reservationId?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "draw-configure";
                            /** Format: uuid */
                            targetId: string;
                            /** @description この抽選器から繰り返し得られる結果の範囲 */
                            description: string;
                            /** @description 説明式の抽選器で設定者が用意する非公開の景品候補。各候補を同じ確率で引く */
                            candidates?: ({
                                /** @enum {string} */
                                kind: "item";
                                label: string;
                                /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                                summons?: string;
                            } | {
                                /** @enum {string} */
                                kind: "skill";
                                text: string;
                            })[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "draw";
                            /** Format: uuid */
                            targetId: string;
                            /** Format: uuid */
                            versionId?: string;
                            /** Format: uuid */
                            paymentItemId?: string;
                            /** @description 同席者に伝える行動の描写 */
                            text?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "search";
                            query: ({
                                /** @enum {string} */
                                kind: "surroundings";
                                /** Format: uuid */
                                vehicleAfter?: string;
                                /** Format: uuid */
                                passengerAfter?: string;
                            } | {
                                /** @enum {string} */
                                kind: "self";
                            } | {
                                /** @enum {string} */
                                kind: "memos";
                                /** Format: uuid */
                                targetId?: string;
                                text?: string;
                            } | {
                                /** @enum {string} */
                                kind: "history";
                                /** Format: uuid */
                                targetId?: string;
                                /** Format: uuid */
                                before?: string;
                            } | {
                                /** @enum {string} */
                                kind: "subject";
                                /** Format: uuid */
                                targetId: string;
                            }) | {
                                /** @enum {string} */
                                kind: "belongings";
                            };
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "contact";
                            /** Format: uuid */
                            targetId: string;
                            /** @description 合流先の同席者へ、合流と同時に届けるコメント */
                            text?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "team-invite" | "team-follow";
                            /** Format: uuid */
                            targetId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "team-join";
                            /** Format: uuid */
                            teamId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "team-status" | "team-leave" | "team-stay";
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "companion-request";
                            /** Format: uuid */
                            targetId: string;
                            text: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "companion-follow" | "companion-wait" | "companion-return" | "companion-dismiss";
                            /** Format: uuid */
                            targetId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "companion-move" | "companion-home";
                            /** Format: uuid */
                            targetId: string;
                            /** Format: uuid */
                            placeId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "companion-status";
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "say";
                            text: string;
                            /** @enum {string} */
                            mode?: "voice" | "nonverbal";
                            /** @default [] */
                            instantNpcs?: (string | {
                                name: string;
                                description: string;
                                /** @description 登場時に持つ品の呼称と個数。申請者の手持ちと同じ呼称の系列品には同じ系列を使う */
                                items?: {
                                    label: string;
                                    count: number;
                                }[];
                            })[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "memo";
                            text: string;
                            /** @default [] */
                            participants?: string[];
                            /** Format: date-time */
                            deferredUntil?: string;
                            dependencies: {
                                key: string;
                                version: number;
                            }[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "promote-npc";
                            /** Format: uuid */
                            sourceRequestId: string;
                            npcIndex: number;
                            description: string;
                            profile?: {
                                /** @description 確定した公開情報として人物像に加える文の案 */
                                additions?: {
                                    text: string;
                                    /** @description 出現時の説明、本人の行動、観測した結果に含まれる根拠の原文 */
                                    basis: string;
                                }[];
                                /** @description 本人が使える技能と適用範囲の案 */
                                skills?: {
                                    text: string;
                                    /** @description 出現時の説明、本人の行動、観測した結果に含まれる根拠の原文 */
                                    basis: string;
                                }[];
                            };
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "explore";
                            /**
                             * Format: uuid
                             * @description 本人が今回使う公開中の拡張法則ID。未指定なら通常の申請
                             */
                            lawId?: string;
                            /**
                             * Format: uuid
                             * @description 確認した内容の改訂を検出する値。旧版の指定には使えない
                             */
                            lawRevision?: string;
                            /** @description 新しい場所の様子と、接続元からの行き方 */
                            text: string;
                            geography?: {
                                /** @description 出発地点から新しい場所へ通じる道の描写 */
                                route: string;
                                /** @description 到着地点で初めて見える様子 */
                                description: string;
                                /** @description toId へ続く道を提案する場合の描写 */
                                exit?: string;
                                /** @description 接続元に含まれる場所か */
                                partOf?: boolean;
                                /** @description 所属する地域の系統名 */
                                series?: string;
                                /** @description 隣接する既知の場所へ通じる近道と、その道の描写 */
                                links?: {
                                    /** Format: uuid */
                                    targetId: string;
                                    text: string;
                                }[];
                                /** @description 特別な手段がなければ着けない場所の、通行の条件。入る人が条件を満たすときだけ通れ、戻りは条件なしで通れる */
                                passage?: {
                                    /** @description 通るのに要る手段。例: 空を飛べること */
                                    requires: string;
                                    /**
                                     * Format: uuid
                                     * @description その条件を満たす、本人の技能・状態・品か、同じ場所にある乗り物のID
                                     */
                                    meansId: string;
                                };
                            };
                            /** @description 新しい場所の呼び名 */
                            label: string;
                            /**
                             * Format: uuid
                             * @description 接続元の場所。本人の現在の所在地にある場所。探索でつながる先は戻り道を含めて各場所12か所まで
                             */
                            fromId: string;
                            /**
                             * Format: uuid
                             * @description 新しい場所の先で道がつながる既存の場所。既に12か所以上とつながる場所は指定できない。行き止まりの奥から先へ進むときは、行き止まりの外の場所を指定する
                             */
                            toId?: string;
                            dependencies: {
                                key: string;
                                version: number;
                            }[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "receive";
                            /** Format: uuid */
                            applicationId: string;
                            accept: boolean;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "comment";
                            text: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "applications";
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "withdraw";
                            /** Format: uuid */
                            applicationId?: string;
                            /**
                             * Format: uuid
                             * @description provideで取り置いた本人の品の取り置きID
                             */
                            contributionId?: string;
                            /**
                             * Format: uuid
                             * @description 辞退する掲示板の依頼または取り下げる予約のID（pendingStatesのreservationId）。予約を立てた本人か、予約の対象の人物が指定できる。取り置き中の品は提供した人に戻り、成立済みの段はそのまま残る
                             */
                            reservationId?: string;
                        } | {
                            /** Format: uuid */
                            storageId: string;
                            /** Format: uuid */
                            itemId: string;
                            count: number;
                            /**
                             * Format: uuid
                             * @description 代価の系列ID。省くと、系列によらずpaymentLabelに合う品を代価に受ける（ADR-191）
                             */
                            paymentSeriesId?: string;
                            paymentLabel: string;
                            paymentCount: number;
                            text: string;
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "offer";
                        } | {
                            count: number;
                            paymentLabel: string;
                            paymentCount: number;
                            /** Format: uuid */
                            buyerId: string;
                            itemLabel: string;
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "offer-exchange";
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "demand";
                            /**
                             * Format: uuid
                             * @description 本人が今回使う公開中の拡張法則ID。未指定なら通常の申請
                             */
                            lawId?: string;
                            /**
                             * Format: uuid
                             * @description 確認した内容の改訂を検出する値。旧版の指定には使えない
                             */
                            lawRevision?: string;
                            /** Format: uuid */
                            targetId: string;
                            text: string;
                            terms: {
                                /** @enum {string} */
                                kind: "trade";
                                itemLabel: string;
                                count: number;
                                paymentLabel: string;
                                /** @description 会話で照合する代価の総数。売買の向きにかかわらず、申請時に指定する */
                                paymentCount?: number;
                                buy: boolean;
                                offerRecordId?: string;
                            } | {
                                /** @enum {string} */
                                kind: "work";
                                purpose: string;
                                terms?: string;
                                completion: string;
                                proof?: {
                                    /** @enum {string} */
                                    kind: "item";
                                    /** Format: uuid */
                                    toId: string;
                                    label: string;
                                    count?: number;
                                } | {
                                    /** @enum {string} */
                                    kind: "report";
                                    /** Format: uuid */
                                    toId: string;
                                };
                                /** Format: uuid */
                                orderTaskId?: string;
                            } | {
                                /** @enum {string} */
                                kind: "action";
                                action: string;
                            };
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "exchange";
                            /** Format: uuid */
                            offerId: string;
                            /** Format: uuid */
                            paymentItemId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "end-turn";
                            /** Format: uuid */
                            to?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "leave" | "finish";
                            /** @description 残る同席者へ、退出と同時に届けるコメント */
                            text?: string;
                        };
                        terms?: boolean;
                        /** @enum {string} */
                        command: "choose";
                        revision: string;
                    } | ({
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "apply";
                        /**
                         * Format: uuid
                         * @description 本人が今回使う公開中の拡張法則ID。未指定なら通常の申請
                         */
                        lawId?: string;
                        /**
                         * Format: uuid
                         * @description 確認した内容の改訂を検出する値。旧版の指定には使えない
                         */
                        lawRevision?: string;
                        action: {
                            /** @enum {string} */
                            type: "summon";
                            /** Format: uuid */
                            itemId: string;
                        } | {
                            /** @enum {string} */
                            type: "direct";
                            text: string;
                            operations: ({
                                /** @enum {string} */
                                type: "locate";
                                /** Format: uuid */
                                subjectId: string;
                                text: string;
                                aboutIds: string[];
                                /**
                                 * Format: uuid
                                 * @description 直接滞在する具体的な場所。複数の場所を参照するときに指定する
                                 */
                                directPlaceId?: string;
                            } | {
                                /** @enum {string} */
                                type: "move";
                                /** Format: uuid */
                                item: string;
                                /**
                                 * Format: uuid
                                 * @description 今持っている存在。所在が未記録ならnull
                                 */
                                from: string | null;
                                /** Format: uuid */
                                to: string;
                                /** @description 対象にする個数。2個以上ある物品では必須で、全部なら今の個数を書く。一部なら、その個数を別の物品として分ける */
                                count?: number;
                                /**
                                 * Format: uuid
                                 * @description 同じ持ち主のもとにある、呼称と中身が同じ別の品のID。指定すると、品をその品の個数に足して1つにまとめる。fromとtoには今の持ち主を書く。個数のない品は1個と数える
                                 */
                                into?: string;
                                /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                basis: string;
                            } | {
                                /** @enum {string} */
                                type: "revoke";
                                /** Format: uuid */
                                person: string;
                                /** Format: uuid */
                                storage: string;
                            } | {
                                /** @enum {string} */
                                type: "consume";
                                /** @description 未確定のときだけ照合する消費効果の案。現在地を使うときは申請ごとに指定する */
                                use?: {
                                    /** @description 満たす欲求のID */
                                    satisfies: string[];
                                    /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                    restore?: {
                                        [key: string]: number;
                                    };
                                    buff?: {
                                        /** @description 消費した本人に残る状態の本文 */
                                        text: string;
                                        /** @description 状態が続く手番数 */
                                        turns: number;
                                    };
                                    /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                    leaves?: string;
                                };
                                /**
                                 * Format: uuid
                                 * @description 物品または技能のID。onSelfなら現在地のIDも指定でき、泉や水瓶の水など、そこに備わるものをその場で飲み食いする。場所は減らない
                                 */
                                id: string;
                                /** @description 減らす個数。2個以上ある物品では省けず、全部なら今の個数を書く */
                                count?: number;
                                /** @description 食べる・飲むなど、消費した物品を本人に作用させる。作用しない物品なら申請を断り、物品は減らない */
                                onSelf?: boolean;
                                /** @description 使わずに捨てる。効果も残る品も出さずに無くす。手に持つ品、今いる自分の保管先の品、本人の技能が対象。onSelfとは併用できない */
                                discard?: boolean;
                            })[];
                            /** @description 対面交換の代価。品を渡す側と代価を払う側のどちらの本人も申請でき、もう一方の承認後に品と代価が同時に移る */
                            payment?: {
                                /**
                                 * Format: uuid
                                 * @description 代価の系列ID
                                 */
                                seriesId: string;
                                /** @description 双方に示す代価の呼称 */
                                label: string;
                                /**
                                 * Format: uuid
                                 * @description 代価を払う人物。operationsのmoveで品を受け取る側
                                 */
                                from: string;
                                /**
                                 * Format: uuid
                                 * @description 代価を受け取る人物。operationsのmoveで品を渡す側
                                 */
                                to: string;
                                count: number;
                                /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                basis: string;
                            };
                            /** Format: date-time */
                            deferredUntil?: string;
                            stealth?: boolean;
                            departAloneOnTimeout?: boolean;
                        } | {
                            /** @enum {string} */
                            type: "generate";
                            plans: {
                                text: string;
                                /** @description 現在地の説明を変える場合の状態の関係IDと改訂後の全文 */
                                revisions?: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                }[];
                                /** @description 経験に残したい今回の工程。本文で試みる手段だけを短く書く */
                                method?: string;
                                aids?: {
                                    /**
                                     * Format: uuid
                                     * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                     */
                                    id: string;
                                    /**
                                     * @description 使用時はused、成功時だけならsuccess
                                     * @enum {string}
                                     */
                                    when: "used" | "success";
                                    /** @description 品に残る変化。状態を終えるときは省く */
                                    text?: string;
                                }[];
                                /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                                materials?: {
                                    /** Format: uuid */
                                    id: string;
                                    count?: number;
                                    /**
                                     * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                     * @enum {string}
                                     */
                                    purpose?: "payment" | "medium" | "source";
                                    /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                    leaves?: string | null;
                                }[];
                                /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                fumble?: {
                                    text: string;
                                    minutes?: number;
                                    release?: string;
                                };
                                /**
                                 * @description craftは通常製作。supplyは現在地からの取り分けが0 SPで成立するときだけ実行する。省略すると自動判定。品を作る操作だけの案に指定する
                                 * @enum {string}
                                 */
                                intent?: "craft" | "supply";
                                /** @description この案で成立させる操作。分解して部品を取り出すなど、一つの行為で複数の物を作るときは配列に並べる。案ごとに一回だけ判定し、成功すると全部成立して材料も一度だけ減る */
                                operation: ({
                                    /** @enum {string} */
                                    type: "create";
                                    label: string;
                                    /** @description 召喚石として成立する場合、呼び出せる個体の呼称 */
                                    summons?: string;
                                    /** @description 完成品を消費したときに本人に生じる変化の案 */
                                    use?: {
                                        /** @description 満たす欲求のID */
                                        satisfies: string[];
                                        /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                        restore?: {
                                            [key: string]: number;
                                        };
                                        buff?: {
                                            /** @description 消費した本人に残る状態の本文 */
                                            text: string;
                                            /** @description 状態が続く手番数 */
                                            turns: number;
                                        };
                                        /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                        leaves?: string;
                                    };
                                    /** @description 身に付けると手持ちに加わる枠数の案 */
                                    carrySlots?: number;
                                    /** @description 個数。数えないまとまりなら省く */
                                    count?: number;
                                    /**
                                     * Format: uuid
                                     * @description 物品を持つ存在。持つ存在の物になる
                                     */
                                    holder: string;
                                    /** @description この物品が成立した根拠。初期設定、または成立した出来事の内容。手紙・掲示・帳面など文字を書いた物品では、書いた本文そのものを書く。この文が物品の文面になり、持つ人と、物品が置かれた場所にいる人が読める */
                                    basis: string;
                                } | {
                                    /** @enum {string} */
                                    type: "grant";
                                    /** Format: uuid */
                                    person: string;
                                    /** Format: uuid */
                                    storage: string;
                                    /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                    basis: string;
                                    /** @description 初めて登録する保管先の希望枠数。既存の枠数は変更しない */
                                    limitSlots?: number;
                                } | {
                                    /** @enum {string} */
                                    type: "learn";
                                    /** Format: uuid */
                                    person: string;
                                    text: string;
                                    /** @description 技能の呼び名。成功時に名前欄へ入る。省くと名前欄は空 */
                                    name?: string;
                                    /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                    basis: string;
                                    /** @description 成功時に消費する本人の習得済み技能ID。1件で発展、複数で統合できる */
                                    consumeSkillIds?: string[];
                                }) | ({
                                    /** @enum {string} */
                                    type: "create";
                                    label: string;
                                    /** @description 召喚石として成立する場合、呼び出せる個体の呼称 */
                                    summons?: string;
                                    /** @description 完成品を消費したときに本人に生じる変化の案 */
                                    use?: {
                                        /** @description 満たす欲求のID */
                                        satisfies: string[];
                                        /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                        restore?: {
                                            [key: string]: number;
                                        };
                                        buff?: {
                                            /** @description 消費した本人に残る状態の本文 */
                                            text: string;
                                            /** @description 状態が続く手番数 */
                                            turns: number;
                                        };
                                        /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                        leaves?: string;
                                    };
                                    /** @description 身に付けると手持ちに加わる枠数の案 */
                                    carrySlots?: number;
                                    /** @description 個数。数えないまとまりなら省く */
                                    count?: number;
                                    /**
                                     * Format: uuid
                                     * @description 物品を持つ存在。持つ存在の物になる
                                     */
                                    holder: string;
                                    /** @description この物品が成立した根拠。初期設定、または成立した出来事の内容。手紙・掲示・帳面など文字を書いた物品では、書いた本文そのものを書く。この文が物品の文面になり、持つ人と、物品が置かれた場所にいる人が読める */
                                    basis: string;
                                } | {
                                    /** @enum {string} */
                                    type: "grant";
                                    /** Format: uuid */
                                    person: string;
                                    /** Format: uuid */
                                    storage: string;
                                    /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                    basis: string;
                                    /** @description 初めて登録する保管先の希望枠数。既存の枠数は変更しない */
                                    limitSlots?: number;
                                } | {
                                    /** @enum {string} */
                                    type: "learn";
                                    /** Format: uuid */
                                    person: string;
                                    text: string;
                                    /** @description 技能の呼び名。成功時に名前欄へ入る。省くと名前欄は空 */
                                    name?: string;
                                    /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                    basis: string;
                                    /** @description 成功時に消費する本人の習得済み技能ID。1件で発展、複数で統合できる */
                                    consumeSkillIds?: string[];
                                })[];
                            }[];
                            /** @description 物品のcreateだけの申請、技能の習得・発展の申請、状態の申請にかける実時間（分）。360分（6時間）まで。成功すると物品・技能・状態はこの時間の後に成立する。60分以上か、requirementsを付けた申請は、ダイスを2回振って低い方の出目を使う */
                            waitMinutes?: number;
                            /** @description 成立の条件を文で書く（例「本人が山頂に着いたら」「鍵を手に入れたら」）。対応する式をwhenConditionに添える。Jevで照合できないときは抽選前に差し戻す */
                            when?: string;
                            whenCondition?: components["schemas"]["WorldConditionExpressionInput"];
                            /** @description 成立に必要な品の呼称と個数。8件まで。現地にいる人が provide で同じ呼称の品を出し、そろうと成立して消費される。by:"action" を付けた要件には行動の呼び名と回数（20回まで）を書く。Jevで照合した行動に成功すると要件1件だけを1回進める */
                            requirements?: {
                                label: string;
                                count: number;
                                /** @enum {string} */
                                by?: "action";
                            }[];
                            /** @description waitMinutes・when・requirementsで後から成立するとき、その時点で続いている必要のある関係ID（状態・所持・所在）。終わっていれば成立しない。8件まで */
                            premises?: string[];
                            /** @description 依頼の報酬（ADR-190）。growthと一緒に指定する。itemIdは本人の手持ちか、今いる場所の本人の保管先にある品、countは行動1回・品1個あたりに払う個数。予約が立つと、1回あたりの個数×全段の要件の合計が取り置かれる。依頼主以外の人の行動が数えられるたび、品が納められるたびに、その人へ払う。納められた品は報酬を取り置いた所に入り、消費されない。依頼を出した場所にいる人の申請では、対象が何であっても候補に載る。払わなかった分は、成立・取りやめ・取り下げで取り置きが解ける。他の人物を対象にした申請には付けられない */
                            reward?: {
                                /** Format: uuid */
                                itemId: string;
                                count: number;
                            };
                            stages?: {
                                outcome: {
                                    /** @enum {string} */
                                    kind: "state" | "skill" | "profile" | "item";
                                    text: string;
                                    count?: number;
                                };
                                /** @default [] */
                                needs?: {
                                    label: string;
                                    count: number;
                                    /** @enum {string} */
                                    by?: "action";
                                }[];
                                /** @default 0 */
                                waitMinutes?: number;
                                when?: {
                                    text: string;
                                    expression: components["schemas"]["WorldConditionExpressionInput"];
                                };
                            }[];
                            /**
                             * @description 多段の予約（ADR-190）。技能の習得か物品の製作の1案に付ける。案のtextに始める行為、操作に身に付く技能かできあがる品、stagesに2〜4段の要件と成果を書く。物を育てて品を得るときは、その物を対象にしたstateのgrowthを使う。waitMinutes・when・requirements・premisesとは一緒に指定できない
                             * @enum {boolean}
                             */
                            growth?: true;
                        } | {
                            /** @enum {string} */
                            type: "generate";
                            placeItem: {
                                /**
                                 * Format: uuid
                                 * @description 現在地の説明を指す状態の関係ID
                                 */
                                relationId: string;
                                /** @description 描写のどの物を何に使いたいか */
                                text: string;
                                /**
                                 * Format: uuid
                                 * @description 対応する現物がすでに分かる場合の物品ID
                                 */
                                itemId?: string;
                                /** @description 初めて特定する物を区別できる現在の説明の連続した原文 */
                                quote?: string;
                                /** @description 初めて特定する現物の呼称 */
                                label?: string;
                                /** @description その物の記述だけを除く必要がある場合の改訂後の説明全文 */
                                revision?: string;
                            };
                        } | {
                            /** @enum {string} */
                            type: "rename";
                            /** Format: uuid */
                            targetId: string;
                            name: string;
                        } | {
                            /** @enum {string} */
                            type: "clarify";
                            /** Format: uuid */
                            targetId: string;
                            text: string;
                            /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                            basis?: string;
                        } | {
                            /** @enum {string} */
                            type: "interpret";
                            /** Format: uuid */
                            targetId: string;
                            text: string;
                        } | {
                            /** @enum {string} */
                            type: "revise-memo";
                            /** Format: uuid */
                            targetId: string;
                            text: string;
                            /** Format: date-time */
                            deferredUntil?: string;
                        } | {
                            /** @enum {string} */
                            type: "increase-count";
                            /** Format: uuid */
                            itemId: string;
                            count: number;
                            text: string;
                            /** @description 現在地の説明を変える場合の状態の関係IDと改訂後の全文 */
                            revisions?: {
                                /** Format: uuid */
                                id: string;
                                text: string;
                            }[];
                            /** @description 経験に残したい今回の工程。本文で試みる手段だけを短く書く */
                            method?: string;
                            aids?: {
                                /**
                                 * Format: uuid
                                 * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                 */
                                id: string;
                                /**
                                 * @description 使用時はused、成功時だけならsuccess
                                 * @enum {string}
                                 */
                                when: "used" | "success";
                                /** @description 品に残る変化。状態を終えるときは省く */
                                text?: string;
                            }[];
                            /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                            materials?: {
                                /** Format: uuid */
                                id: string;
                                count?: number;
                                /**
                                 * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                 * @enum {string}
                                 */
                                purpose?: "payment" | "medium" | "source";
                                /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                leaves?: string | null;
                            }[];
                            /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                            fumble?: {
                                text: string;
                                minutes?: number;
                                release?: string;
                            };
                        } | {
                            /** @enum {string} */
                            type: "attach";
                            /** Format: uuid */
                            itemId: string;
                            /** @description この品で増える手持ち枠数の案。未確定のときだけ照合する。入れ物でない品は0 */
                            carrySlots?: number;
                        } | {
                            /** @enum {string} */
                            type: "detach";
                            /** Format: uuid */
                            stateId: string;
                        } | {
                            /** @enum {string} */
                            type: "share-storage";
                            /** Format: uuid */
                            person: string;
                            /** Format: uuid */
                            storage: string;
                            /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                            basis: string;
                        } | {
                            /** @enum {string} */
                            type: "state";
                            /** @description 状態を付ける・終える対象。同じ場所の複数人に一度に作用するときは配列に並べる。判定は1回で、成功すると承認した人それぞれに反映する */
                            targetId: string | string[];
                            text: string;
                            description: string;
                            /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                            performed?: string;
                            effects?: {
                                /** Format: uuid */
                                targetId: string;
                                /** @description 対象に残る状態。何も残らないときは空配列 */
                                states: {
                                    text: string;
                                    /** @description 持続時間（分）。自然終了しない場合はnull */
                                    minutes?: number | null;
                                    release?: string;
                                    commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                    while?: components["schemas"]["WorldConditionExpressionInput"];
                                }[];
                                /** @description その対象から消える状態の関係ID */
                                endStateIds?: string[];
                            }[];
                            /** Format: uuid */
                            stateId?: string;
                            /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                            materials?: {
                                /** Format: uuid */
                                id: string;
                                count?: number;
                            }[];
                            /** Format: uuid */
                            attachedItemId?: string;
                            minutes?: number;
                            /** @enum {boolean} */
                            affectsMovement?: true;
                            commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                            /** @enum {string} */
                            feature?: "vehicle";
                            /** @description 物品のcreateだけの申請、技能の習得・発展の申請、状態の申請にかける実時間（分）。360分（6時間）まで。成功すると物品・技能・状態はこの時間の後に成立する。60分以上か、requirementsを付けた申請は、ダイスを2回振って低い方の出目を使う */
                            waitMinutes?: number;
                            /** @description 成立の条件を文で書く（例「本人が山頂に着いたら」「鍵を手に入れたら」）。対応する式をwhenConditionに添える。Jevで照合できないときは抽選前に差し戻す */
                            when?: string;
                            whenCondition?: components["schemas"]["WorldConditionExpressionInput"];
                            /** @description 成立に必要な品の呼称と個数。8件まで。現地にいる人が provide で同じ呼称の品を出し、そろうと成立して消費される。by:"action" を付けた要件には行動の呼び名と回数（20回まで）を書く。Jevで照合した行動に成功すると要件1件だけを1回進める */
                            requirements?: {
                                label: string;
                                count: number;
                                /** @enum {string} */
                                by?: "action";
                            }[];
                            /** @description waitMinutes・when・requirementsで後から成立するとき、その時点で続いている必要のある関係ID（状態・所持・所在）。終わっていれば成立しない。8件まで */
                            premises?: string[];
                            /** @description 依頼の報酬（ADR-190）。growthと一緒に指定する。itemIdは本人の手持ちか、今いる場所の本人の保管先にある品、countは行動1回・品1個あたりに払う個数。予約が立つと、1回あたりの個数×全段の要件の合計が取り置かれる。依頼主以外の人の行動が数えられるたび、品が納められるたびに、その人へ払う。納められた品は報酬を取り置いた所に入り、消費されない。依頼を出した場所にいる人の申請では、対象が何であっても候補に載る。払わなかった分は、成立・取りやめ・取り下げで取り置きが解ける。他の人物を対象にした申請には付けられない */
                            reward?: {
                                /** Format: uuid */
                                itemId: string;
                                count: number;
                            };
                            stages?: {
                                outcome: {
                                    /** @enum {string} */
                                    kind: "state" | "skill" | "profile" | "item";
                                    text: string;
                                    count?: number;
                                };
                                /** @default [] */
                                needs?: {
                                    label: string;
                                    count: number;
                                    /** @enum {string} */
                                    by?: "action";
                                }[];
                                /** @default 0 */
                                waitMinutes?: number;
                                when?: {
                                    text: string;
                                    expression: components["schemas"]["WorldConditionExpressionInput"];
                                };
                            }[];
                            /**
                             * @description 多段の予約（ADR-190）。対象を1つ（物、場所、本人、他の登録済みの人物）指定し、textに始める行為、descriptionに育った先の望み、stagesに2〜4段の要件と成果を書く。Jevが照合した行動は誰の申請でも成功時に数える。profileを付けると、望みをプロフィールの項目として育てる。他の人物を対象にすると、その人物が受領で承認したときに予約になる。1つの対象に3件まで。waitMinutes・when・requirements・premises・stateId・minutes・付着・乗り物とは一緒に指定できない
                             * @enum {boolean}
                             */
                            growth?: true;
                            /**
                             * @description 成立した状態を対象の人物のプロフィールの項目として記録する。waitMinutes・when・requirementsのどれかを付けた申請に指定する。他の人物を対象にすると、その人物が受領で承認したときに予約になる。stateIdにプロフィールの項目を指定した置き換えは、指定しなくてもプロフィールとして記録する。1人8件まで
                             * @enum {boolean}
                             */
                            profile?: true;
                        } | {
                            /** @enum {string} */
                            type: "state";
                            /** @enum {string} */
                            operation: "end";
                            /** @description 状態を付ける・終える対象。同じ場所の複数人に一度に作用するときは配列に並べる。判定は1回で、成功すると承認した人それぞれに反映する */
                            targetId: string | string[];
                            text: string;
                            endStateIds: string[];
                            description?: string;
                        } | {
                            /** @enum {string} */
                            type: "record-observation";
                            /** Format: uuid */
                            observationId: string;
                            participants?: string[];
                        } | {
                            /** @enum {string} */
                            type: "oppose";
                            text: string;
                            /** @description 対抗の相手。1回の行動で複数の相手に、または同じ相手に続けて働きかけるときは配列に並べる（合計5件まで）。同じIDを並べた数が、その相手へ働きかける回数になる。判定は1回で、並べた数が多いほど厳しくなる */
                            targetId: string | string[];
                            description: string;
                            revisions?: {
                                /** Format: uuid */
                                id: string;
                                text: string;
                            }[];
                            /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                            performed?: string;
                            failed?: string;
                            anonymous?: string;
                            effects?: {
                                /** Format: uuid */
                                targetId: string;
                                /** @description 対象に残る状態。何も残らないときは空配列 */
                                states: {
                                    text: string;
                                    /** @description 持続時間（分）。自然終了しない場合はnull */
                                    minutes?: number | null;
                                    release?: string;
                                    commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                    while?: components["schemas"]["WorldConditionExpressionInput"];
                                }[];
                                /** @description その対象から消える状態の関係ID */
                                endStateIds?: string[];
                                /** @description 相手に傷を与える試み。残る傷は states に書く。相手が倒れるかは、相手に付いた不利な状態の数で決まる */
                                damage?: boolean;
                                separate?: number;
                                stays?: boolean;
                                /** Format: uuid */
                                placeId?: string;
                                placeName?: string;
                            }[];
                            aids?: {
                                /**
                                 * Format: uuid
                                 * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                 */
                                id: string;
                                /**
                                 * @description 使用時はused、成功時だけならsuccess
                                 * @enum {string}
                                 */
                                when: "used" | "success";
                                /** @description 品に残る変化。状態を終えるときは省く */
                                text?: string;
                            }[];
                            /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                            materials?: {
                                /** Format: uuid */
                                id: string;
                                count?: number;
                                /**
                                 * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                 * @enum {string}
                                 */
                                purpose?: "payment" | "medium" | "source";
                                /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                leaves?: string | null;
                            }[];
                            /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                            fumble?: {
                                text: string;
                                minutes?: number;
                                release?: string;
                            };
                            /** Format: uuid */
                            replacesStateId?: string;
                        } | {
                            /** @enum {string} */
                            type: "law";
                            text: string;
                            /** @description 法則の枠の名前と、選んだID */
                            picks: {
                                [key: string]: string;
                            };
                            /**
                             * @description 法則がfreeのときに付ける。SPを使わず抽選もしない
                             * @enum {boolean}
                             */
                            free?: true;
                        } | {
                            /** @enum {string} */
                            type: "remove-place-item";
                            revisions?: {
                                /** Format: uuid */
                                id: string;
                                text: string;
                            }[];
                            text: string;
                            /** Format: uuid */
                            placeId: string;
                            /** Format: uuid */
                            itemId: string;
                            /** @description 減らす個数。省くと全部 */
                            count?: number;
                        } | {
                            /** @enum {string} */
                            type: "seize";
                            text: string;
                            revisions?: {
                                /** Format: uuid */
                                id: string;
                                text: string;
                            }[];
                            /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                            performed?: string;
                            failed?: string;
                            anonymous?: string;
                            effects?: {
                                /** Format: uuid */
                                targetId: string;
                                /** @description 対象に残る状態。何も残らないときは空配列 */
                                states: {
                                    text: string;
                                    /** @description 持続時間（分）。自然終了しない場合はnull */
                                    minutes?: number | null;
                                    release?: string;
                                    commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                    while?: components["schemas"]["WorldConditionExpressionInput"];
                                }[];
                                /** @description その対象から消える状態の関係ID */
                                endStateIds?: string[];
                                /** @description 相手に傷を与える試み。残る傷は states に書く。相手が倒れるかは、相手に付いた不利な状態の数で決まる */
                                damage?: boolean;
                                separate?: number;
                                stays?: boolean;
                                /** Format: uuid */
                                placeId?: string;
                                placeName?: string;
                            }[];
                            aids?: {
                                /**
                                 * Format: uuid
                                 * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                 */
                                id: string;
                                /**
                                 * @description 使用時はused、成功時だけならsuccess
                                 * @enum {string}
                                 */
                                when: "used" | "success";
                                /** @description 品に残る変化。状態を終えるときは省く */
                                text?: string;
                            }[];
                            /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                            materials?: {
                                /** Format: uuid */
                                id: string;
                                count?: number;
                                /**
                                 * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                 * @enum {string}
                                 */
                                purpose?: "payment" | "medium" | "source";
                                /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                leaves?: string | null;
                            }[];
                            /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                            fumble?: {
                                text: string;
                                minutes?: number;
                                release?: string;
                            };
                            operation: {
                                /** @enum {string} */
                                type: "move";
                                /** Format: uuid */
                                item: string;
                                /** Format: uuid */
                                from: string;
                                /** Format: uuid */
                                to: string;
                                /** @description 対象にする個数。2個以上ある物品では必須で、全部なら今の個数を書く。一部なら、その個数を別の物品として分ける */
                                count?: number;
                                /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                basis: string;
                            };
                            stealth?: boolean;
                        };
                        /** @description 予約のID（pendingStatesのreservationId）と要件の番号（index）で、進める要件を1件に絞る。指定しなければ、Jevが行動に最も合うと判断した1件が対象。同点なら候補順で選ぶ。要件に合う行動がダイス判定に成功したときだけ1回と数える。数えたかどうかと理由はadvanced.messageに出る。状態、1案の製作・習得・取り寄せに指定でき、when・requirementsを付けた申請には指定できない */
                        advances?: {
                            /** Format: uuid */
                            reservationId: string;
                            requirement: number;
                        };
                        expectedSp: number;
                        dependencies: {
                            key: string;
                            version: number;
                        }[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "observe";
                        /** Format: uuid */
                        targetId?: string;
                        text?: string;
                        /**
                         * @description 読む記録の種類。省くと、対象にある記録をすべて読む
                         * @enum {string}
                         */
                        record?: "description" | "states" | "items";
                        query?: {
                            /** @enum {string} */
                            kind: "surroundings";
                            /** Format: uuid */
                            vehicleAfter?: string;
                            /** Format: uuid */
                            passengerAfter?: string;
                        } | {
                            /** @enum {string} */
                            kind: "self";
                        } | {
                            /** @enum {string} */
                            kind: "subject";
                            /** Format: uuid */
                            targetId: string;
                        } | {
                            /** @enum {string} */
                            kind: "seek";
                        };
                        dependencies: {
                            key: string;
                            version: number;
                        }[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        targetId: string;
                        /** @enum {string} */
                        command: "draw-table-edit";
                        fromPublished?: boolean;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        targetId: string;
                        /** @enum {string} */
                        command: "draw-table-show";
                        /** @enum {string} */
                        view: "draft" | "published";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        targetId: string;
                        revision: number;
                        /** @enum {string} */
                        command: "draw-table-settings";
                        description: string;
                        price: {
                            /**
                             * Format: uuid
                             * @description 代価を受け取る保管先。省くと、持っていれば引ける条件になり、品は渡さない
                             */
                            storageId?: string;
                            /** Format: uuid */
                            paymentSeriesId: string;
                            paymentLabel: string;
                            count: number;
                        } | null;
                        /** @description 在庫の景品の残りがこの回数分以下になった抽選で、管理者へお知らせを送る。省くと送らない */
                        lowStock?: number;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        targetId: string;
                        revision: number;
                        /** @enum {string} */
                        command: "draw-table-put";
                        /** Format: uuid */
                        entryId?: string;
                        weight?: number;
                        result: {
                            /** @enum {string} */
                            kind: "item";
                            label: string;
                            /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                            summons?: string;
                        } | {
                            /** @enum {string} */
                            kind: "skill";
                            text: string;
                        } | {
                            /** @enum {string} */
                            kind: "message";
                            text: string;
                        } | {
                            /** @enum {string} */
                            kind: "stock";
                            /** Format: uuid */
                            storageId: string;
                            /** Format: uuid */
                            itemId: string;
                            count: number;
                        };
                        /** @description 当たった後に景品を得るための試み。指定すると、当たった人の技能と持ち物を材料にダイスを振り、成功したときだけ景品を渡す */
                        attempt?: string;
                        /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                        fumble?: {
                            text: string;
                            minutes?: number;
                            release?: string;
                        };
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        targetId: string;
                        revision: number;
                        /** @enum {string} */
                        command: "draw-table-remove";
                        /** Format: uuid */
                        entryId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        targetId: string;
                        revision: number;
                        /** @enum {string} */
                        command: "draw-table-publish";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "storage-list";
                        /** Format: uuid */
                        after?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        command: "storage-post";
                        /**
                         * Format: uuid
                         * @description 保管先の中の品（登録者だけ）か、手元の品（保管先へ移して預ける）
                         */
                        itemId: string;
                        allocations: {
                            count: number;
                            /** Format: uuid */
                            recipientId?: string;
                        }[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        command: "storage-offers";
                        /** Format: uuid */
                        after?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        command: "storage-claim";
                        /** Format: uuid */
                        allocationId: string;
                        count: number;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        command: "storage-withdraw";
                        /** Format: uuid */
                        allocationId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        command: "storage-history";
                        /** Format: uuid */
                        after?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        command: "storage-relocate";
                        /** Format: uuid */
                        placeId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "blueprint-templates";
                        /** Format: uuid */
                        after?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "blueprint-propose";
                        plan: {
                            /** Format: uuid */
                            templateId: string;
                            /** Format: uuid */
                            placeId: string;
                            /** Format: uuid */
                            keeperId: string;
                            description: string;
                            /** @description 建屋か保管先を設置する設計図で、規模と用途に見合う希望の保管枠数 */
                            storageLimitSlots?: number;
                            product?: {
                                /** @description 完成品の名前。labelSourceId を指定するときは省く */
                                label?: string;
                                /**
                                 * Format: uuid
                                 * @description 完成時に名前を1件引く固定表を持つ対象。自分が管理し、候補が物品だけで代価のない公開済みの表に限る
                                 */
                                labelSourceId?: string;
                                /**
                                 * Format: uuid
                                 * @description 完成品に同じ抽選を付ける元の対象。自分が管理する公開済みの固定表に限る
                                 */
                                drawSourceId?: string;
                            };
                            building?: {
                                label: string;
                                materials?: {
                                    label: string;
                                    count: number;
                                    /** @enum {string} */
                                    usage: "consume" | "tool";
                                }[];
                            };
                            shop?: {
                                stock: {
                                    /** Format: uuid */
                                    itemId: string;
                                    count: number;
                                    /**
                                     * Format: uuid
                                     * @description 代価の系列ID。省くと、系列によらずpaymentLabelに合う品を代価に受ける（ADR-191）
                                     */
                                    paymentSeriesId?: string;
                                    paymentLabel: string;
                                    paymentCount: number;
                                    text: string;
                                    stockCount: number;
                                }[];
                            };
                        };
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "blueprint-list";
                        /** Format: uuid */
                        after?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "blueprint-show";
                        /** Format: uuid */
                        questId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "blueprint-consent";
                        /** Format: uuid */
                        questId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "blueprint-start";
                        /** Format: uuid */
                        questId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "provide";
                        /**
                         * Format: uuid
                         * @description 材料を集めている予約（設計図の段階か状態）
                         */
                        reservationId: string;
                        requirement: number;
                        /** Format: uuid */
                        itemId: string;
                        count: number;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "blueprint-cancel";
                        /** Format: uuid */
                        questId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "home-set";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "base-configure";
                        /**
                         * Format: uuid
                         * @description 本人が保管先に登録した場所か、設置した家具
                         */
                        placeId: string;
                        /**
                         * @description openは誰でも、invitedは許可した人物と登録者だけが入れて、預けられる
                         * @enum {string}
                         */
                        access?: "open" | "invited";
                        /** @description この場所に直接いられる人数。nullで上限をなくす。場所だけ */
                        capacity?: number | null;
                        /** @description 外から入るたびに払わせる系列品と個数。nullでなくす。場所だけ */
                        fee?: {
                            /**
                             * Format: uuid
                             * @description 入場料にする系列品。本人の手持ちから選ぶ
                             */
                            itemId: string;
                            count: number;
                            /** @description trueなら、持っていれば入れて、品は引かない */
                            keep?: boolean;
                        } | null;
                        /** @description 登録者以外が預けられる宛先。publicは誰でも、addressedは指定した人物だけが受け取れる。空にすると預けられない */
                        pickup?: ("public" | "addressed")[];
                        /** @description trueなら、登録者以外も、この場所にいる間、ここに置かれた品を自分のために使える。持ち出しはできない。場所だけ */
                        consume?: boolean;
                        /** @description 入れて、預けられる人物の一覧。指定すると置き換わる */
                        allow?: string[];
                        /** @description 出入りと預け入れを禁じる人物の一覧。指定すると置き換わる */
                        ban?: string[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "vehicle-request-control";
                        /** Format: uuid */
                        vehicleId: string;
                        oppose?: boolean;
                        /** Format: uuid */
                        applicationId?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "vehicle-board";
                        /** Format: uuid */
                        vehicleId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "vehicle-leave";
                        /** Format: uuid */
                        vehicleId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "vehicle-travel";
                        /** Format: uuid */
                        vehicleId: string;
                        /** Format: uuid */
                        destinationId: string;
                    } | {
                        text: string;
                        effect?: {
                            revisions?: {
                                /** Format: uuid */
                                id: string;
                                text: string;
                            }[];
                            /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                            performed?: string;
                            failed?: string;
                            anonymous?: string;
                            effects?: {
                                /** Format: uuid */
                                targetId: string;
                                /** @description 対象に残る状態。何も残らないときは空配列 */
                                states: {
                                    text: string;
                                    /** @description 持続時間（分）。自然終了しない場合はnull */
                                    minutes?: number | null;
                                    release?: string;
                                    commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                    while?: components["schemas"]["WorldConditionExpressionInput"];
                                }[];
                                /** @description その対象から消える状態の関係ID */
                                endStateIds?: string[];
                                /** @description 相手に傷を与える試み。残る傷は states に書く。相手が倒れるかは、相手に付いた不利な状態の数で決まる */
                                damage?: boolean;
                                separate?: number;
                                stays?: boolean;
                                /** Format: uuid */
                                placeId?: string;
                                placeName?: string;
                            }[];
                            aids?: {
                                /**
                                 * Format: uuid
                                 * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                 */
                                id: string;
                                /**
                                 * @description 使用時はused、成功時だけならsuccess
                                 * @enum {string}
                                 */
                                when: "used" | "success";
                                /** @description 品に残る変化。状態を終えるときは省く */
                                text?: string;
                            }[];
                            /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                            materials?: {
                                /** Format: uuid */
                                id: string;
                                count?: number;
                                /**
                                 * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                 * @enum {string}
                                 */
                                purpose?: "payment" | "medium" | "source";
                                /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                leaves?: string | null;
                            }[];
                            /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                            fumble?: {
                                text: string;
                                minutes?: number;
                                release?: string;
                            };
                            /** @description その場の存在、または同席している出現個体のID。複数に働きかけるときは配列 */
                            targetId: string | string[];
                            /** @description 後から対象を調べて観察できる状態 */
                            state: string;
                            /**
                             * Format: uuid
                             * @description 同じ性質について置き換える既存状態のID
                             */
                            replacesStateId?: string;
                        };
                        departs?: boolean;
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "npc-action";
                        /** Format: uuid */
                        npcId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "start";
                        /**
                         * Format: uuid
                         * @description 掲示板で受注する依頼のID
                         */
                        reservationId?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "draw-configure";
                        /** Format: uuid */
                        targetId: string;
                        /** @description この抽選器から繰り返し得られる結果の範囲 */
                        description: string;
                        /** @description 説明式の抽選器で設定者が用意する非公開の景品候補。各候補を同じ確率で引く */
                        candidates?: ({
                            /** @enum {string} */
                            kind: "item";
                            label: string;
                            /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                            summons?: string;
                        } | {
                            /** @enum {string} */
                            kind: "skill";
                            text: string;
                        })[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "draw";
                        /** Format: uuid */
                        targetId: string;
                        /** Format: uuid */
                        versionId?: string;
                        /** Format: uuid */
                        paymentItemId?: string;
                        /** @description 同席者に伝える行動の描写 */
                        text?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "search";
                        query: ({
                            /** @enum {string} */
                            kind: "surroundings";
                            /** Format: uuid */
                            vehicleAfter?: string;
                            /** Format: uuid */
                            passengerAfter?: string;
                        } | {
                            /** @enum {string} */
                            kind: "self";
                        } | {
                            /** @enum {string} */
                            kind: "memos";
                            /** Format: uuid */
                            targetId?: string;
                            text?: string;
                        } | {
                            /** @enum {string} */
                            kind: "history";
                            /** Format: uuid */
                            targetId?: string;
                            /** Format: uuid */
                            before?: string;
                        } | {
                            /** @enum {string} */
                            kind: "subject";
                            /** Format: uuid */
                            targetId: string;
                        }) | {
                            /** @enum {string} */
                            kind: "belongings";
                        };
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "contact";
                        /** Format: uuid */
                        targetId: string;
                        /** @description 合流先の同席者へ、合流と同時に届けるコメント */
                        text?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "team-invite" | "team-follow";
                        /** Format: uuid */
                        targetId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "team-join";
                        /** Format: uuid */
                        teamId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "team-status" | "team-leave" | "team-stay";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "companion-request";
                        /** Format: uuid */
                        targetId: string;
                        text: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "companion-follow" | "companion-wait" | "companion-return" | "companion-dismiss";
                        /** Format: uuid */
                        targetId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "companion-move" | "companion-home";
                        /** Format: uuid */
                        targetId: string;
                        /** Format: uuid */
                        placeId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "companion-status";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "say";
                        text: string;
                        /** @enum {string} */
                        mode?: "voice" | "nonverbal";
                        /** @default [] */
                        instantNpcs?: (string | {
                            name: string;
                            description: string;
                            /** @description 登場時に持つ品の呼称と個数。申請者の手持ちと同じ呼称の系列品には同じ系列を使う */
                            items?: {
                                label: string;
                                count: number;
                            }[];
                        })[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "memo";
                        text: string;
                        /** @default [] */
                        participants?: string[];
                        /** Format: date-time */
                        deferredUntil?: string;
                        dependencies: {
                            key: string;
                            version: number;
                        }[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "promote-npc";
                        /** Format: uuid */
                        sourceRequestId: string;
                        npcIndex: number;
                        description: string;
                        profile?: {
                            /** @description 確定した公開情報として人物像に加える文の案 */
                            additions?: {
                                text: string;
                                /** @description 出現時の説明、本人の行動、観測した結果に含まれる根拠の原文 */
                                basis: string;
                            }[];
                            /** @description 本人が使える技能と適用範囲の案 */
                            skills?: {
                                text: string;
                                /** @description 出現時の説明、本人の行動、観測した結果に含まれる根拠の原文 */
                                basis: string;
                            }[];
                        };
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "explore";
                        /**
                         * Format: uuid
                         * @description 本人が今回使う公開中の拡張法則ID。未指定なら通常の申請
                         */
                        lawId?: string;
                        /**
                         * Format: uuid
                         * @description 確認した内容の改訂を検出する値。旧版の指定には使えない
                         */
                        lawRevision?: string;
                        /** @description 新しい場所の様子と、接続元からの行き方 */
                        text: string;
                        geography?: {
                            /** @description 出発地点から新しい場所へ通じる道の描写 */
                            route: string;
                            /** @description 到着地点で初めて見える様子 */
                            description: string;
                            /** @description toId へ続く道を提案する場合の描写 */
                            exit?: string;
                            /** @description 接続元に含まれる場所か */
                            partOf?: boolean;
                            /** @description 所属する地域の系統名 */
                            series?: string;
                            /** @description 隣接する既知の場所へ通じる近道と、その道の描写 */
                            links?: {
                                /** Format: uuid */
                                targetId: string;
                                text: string;
                            }[];
                            /** @description 特別な手段がなければ着けない場所の、通行の条件。入る人が条件を満たすときだけ通れ、戻りは条件なしで通れる */
                            passage?: {
                                /** @description 通るのに要る手段。例: 空を飛べること */
                                requires: string;
                                /**
                                 * Format: uuid
                                 * @description その条件を満たす、本人の技能・状態・品か、同じ場所にある乗り物のID
                                 */
                                meansId: string;
                            };
                        };
                        /** @description 新しい場所の呼び名 */
                        label: string;
                        /**
                         * Format: uuid
                         * @description 接続元の場所。本人の現在の所在地にある場所。探索でつながる先は戻り道を含めて各場所12か所まで
                         */
                        fromId: string;
                        /**
                         * Format: uuid
                         * @description 新しい場所の先で道がつながる既存の場所。既に12か所以上とつながる場所は指定できない。行き止まりの奥から先へ進むときは、行き止まりの外の場所を指定する
                         */
                        toId?: string;
                        dependencies: {
                            key: string;
                            version: number;
                        }[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "receive";
                        /** Format: uuid */
                        applicationId: string;
                        accept: boolean;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "comment";
                        text: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "applications";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "withdraw";
                        /** Format: uuid */
                        applicationId?: string;
                        /**
                         * Format: uuid
                         * @description provideで取り置いた本人の品の取り置きID
                         */
                        contributionId?: string;
                        /**
                         * Format: uuid
                         * @description 辞退する掲示板の依頼または取り下げる予約のID（pendingStatesのreservationId）。予約を立てた本人か、予約の対象の人物が指定できる。取り置き中の品は提供した人に戻り、成立済みの段はそのまま残る
                         */
                        reservationId?: string;
                    } | {
                        /** Format: uuid */
                        storageId: string;
                        /** Format: uuid */
                        itemId: string;
                        count: number;
                        /**
                         * Format: uuid
                         * @description 代価の系列ID。省くと、系列によらずpaymentLabelに合う品を代価に受ける（ADR-191）
                         */
                        paymentSeriesId?: string;
                        paymentLabel: string;
                        paymentCount: number;
                        text: string;
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "offer";
                    } | {
                        count: number;
                        paymentLabel: string;
                        paymentCount: number;
                        /** Format: uuid */
                        buyerId: string;
                        itemLabel: string;
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "offer-exchange";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "demand";
                        /**
                         * Format: uuid
                         * @description 本人が今回使う公開中の拡張法則ID。未指定なら通常の申請
                         */
                        lawId?: string;
                        /**
                         * Format: uuid
                         * @description 確認した内容の改訂を検出する値。旧版の指定には使えない
                         */
                        lawRevision?: string;
                        /** Format: uuid */
                        targetId: string;
                        text: string;
                        terms: {
                            /** @enum {string} */
                            kind: "trade";
                            itemLabel: string;
                            count: number;
                            paymentLabel: string;
                            /** @description 会話で照合する代価の総数。売買の向きにかかわらず、申請時に指定する */
                            paymentCount?: number;
                            buy: boolean;
                            offerRecordId?: string;
                        } | {
                            /** @enum {string} */
                            kind: "work";
                            purpose: string;
                            terms?: string;
                            completion: string;
                            proof?: {
                                /** @enum {string} */
                                kind: "item";
                                /** Format: uuid */
                                toId: string;
                                label: string;
                                count?: number;
                            } | {
                                /** @enum {string} */
                                kind: "report";
                                /** Format: uuid */
                                toId: string;
                            };
                            /** Format: uuid */
                            orderTaskId?: string;
                        } | {
                            /** @enum {string} */
                            kind: "action";
                            action: string;
                        };
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "exchange";
                        /** Format: uuid */
                        offerId: string;
                        /** Format: uuid */
                        paymentItemId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "end-turn";
                        /** Format: uuid */
                        to?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "leave" | "finish";
                        /** @description 残る同席者へ、退出と同時に届けるコメント */
                        text?: string;
                    });
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            [key: string]: unknown;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                            blockingStates?: {
                                /** Format: uuid */
                                stateId: string;
                                shortId: string;
                                text: string;
                                until?: number;
                            }[];
                            capacity?: {
                                /** Format: uuid */
                                holderId: string;
                                usedSlots: number;
                                limitSlots: number;
                                projectedSlots: number;
                            };
                            item?: {
                                /** Format: uuid */
                                itemId: string;
                                requestedCount: number;
                                maxAcceptableCount: number;
                            };
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/session/requests/{requestId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                    trade?: "true";
                };
                header?: never;
                path: {
                    id: string;
                    requestId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            requestId: string;
                            /** @enum {string} */
                            state: "accepted";
                            trade: {
                                /**
                                 * Format: date-time
                                 * @description 成立時刻
                                 */
                                at: string;
                                /**
                                 * @description 照会した本人の側
                                 * @enum {string}
                                 */
                                role: "seller" | "buyer";
                                /** @description 成立時の相手の名前。退会や停止の有無を確かめられない相手は「記録なし」 */
                                counterpart: string;
                                /** @description 品目と数量 */
                                items: {
                                    label: string;
                                    count: number | "記録なし";
                                }[];
                                /** @description 総額 */
                                payment: {
                                    label: string;
                                    count: number | "記録なし";
                                }[];
                                /** @description 総額÷数量。割り切れなければ「3個で銅貨×10」 */
                                unitPrice: string;
                            };
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            /** @enum {string} */
                            state: "pending" | "confirmed" | "cancelled" | "unresolved";
                            /** @enum {string} */
                            phase?: "judging" | "awaiting-commit" | "settling" | "unverified";
                            /** Format: uuid */
                            commitId?: string;
                            outcome?: {
                                success: boolean;
                                roll?: number;
                                setting?: {
                                    count?: number;
                                    sides: number;
                                    successThrough: number;
                                };
                                proposals?: {
                                    success: boolean;
                                    roll?: number;
                                    setting?: {
                                        count?: number;
                                        sides: number;
                                        successThrough: number;
                                    };
                                }[];
                            };
                            sp: {
                                reserved: number;
                                spent: number;
                                /** Format: date-time */
                                resetsAt?: string;
                            };
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            /** @enum {string} */
                            state: "receiving" | "accepted" | "rejected" | "expired" | "cancelled";
                            receiptResult?: {
                                /** Format: uuid */
                                applicationId: string;
                                /** @enum {string} */
                                outcome: "accepted" | "rejected" | "expired" | "cancelled";
                                turn: number;
                                /** Format: date-time */
                                at: string;
                                message: string;
                                code?: string;
                                rejectedBy?: {
                                    /** Format: uuid */
                                    actorId: string;
                                    name: string;
                                };
                                unanswered?: string[];
                            };
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/book": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                    experiences?: "partial" | "skip";
                    query?: string;
                    relatedTo?: string;
                    after?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            items: {
                                id: string;
                                label: string;
                                detail?: string;
                                /** @enum {string} */
                                kind?: "item" | "state" | "skill" | "experience" | "record";
                                sourceVersion?: string;
                                tags?: string[];
                                category?: string;
                                bookmarked?: boolean;
                                summarizableText?: string;
                                cost?: {
                                    usedBytes: number;
                                    materialBytes: number;
                                };
                                reason?: string;
                                required?: boolean;
                            }[];
                            /** Format: uuid */
                            next?: string;
                            /** @enum {string} */
                            experienceState?: "unavailable";
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                            blockingStates?: {
                                /** Format: uuid */
                                stateId: string;
                                shortId: string;
                                text: string;
                                until?: number;
                            }[];
                            capacity?: {
                                /** Format: uuid */
                                holderId: string;
                                usedSlots: number;
                                limitSlots: number;
                                projectedSlots: number;
                            };
                            item?: {
                                /** Format: uuid */
                                itemId: string;
                                requestedCount: number;
                                maxAcceptableCount: number;
                            };
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/session/evidence": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        id: string;
                        sourceVersion: string;
                        tags?: string[];
                        category?: string | null;
                        bookmarked?: boolean;
                        summary?: string;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            id: string;
                            label: string;
                            detail?: string;
                            /** @enum {string} */
                            kind?: "item" | "state" | "skill" | "experience" | "record";
                            sourceVersion?: string;
                            tags?: string[];
                            category?: string;
                            bookmarked?: boolean;
                            summarizableText?: string;
                            cost?: {
                                usedBytes: number;
                                materialBytes: number;
                            };
                            reason?: string;
                            required?: boolean;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                            blockingStates?: {
                                /** Format: uuid */
                                stateId: string;
                                shortId: string;
                                text: string;
                                until?: number;
                            }[];
                            capacity?: {
                                /** Format: uuid */
                                holderId: string;
                                usedSlots: number;
                                limitSlots: number;
                                projectedSlots: number;
                            };
                            item?: {
                                /** Format: uuid */
                                itemId: string;
                                requestedCount: number;
                                maxAcceptableCount: number;
                            };
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/session/choices": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                    experiences?: "partial" | "skip";
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        template: string;
                        picks: {
                            [key: string]: string;
                        };
                        evidence: string[];
                        research?: {
                            query?: string;
                            /** @enum {string} */
                            kind?: "item" | "state" | "skill" | "experience" | "record";
                            category?: string;
                            tag?: string;
                            bookmarked?: boolean;
                            /** Format: uuid */
                            relatedTo?: string;
                            /** Format: uuid */
                            after?: string;
                        };
                        direct?: {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "apply";
                            /**
                             * Format: uuid
                             * @description 本人が今回使う公開中の拡張法則ID。未指定なら通常の申請
                             */
                            lawId?: string;
                            /**
                             * Format: uuid
                             * @description 確認した内容の改訂を検出する値。旧版の指定には使えない
                             */
                            lawRevision?: string;
                            action: {
                                /** @enum {string} */
                                type: "summon";
                                /** Format: uuid */
                                itemId: string;
                            } | {
                                /** @enum {string} */
                                type: "direct";
                                text: string;
                                operations: ({
                                    /** @enum {string} */
                                    type: "locate";
                                    /** Format: uuid */
                                    subjectId: string;
                                    text: string;
                                    aboutIds: string[];
                                    /**
                                     * Format: uuid
                                     * @description 直接滞在する具体的な場所。複数の場所を参照するときに指定する
                                     */
                                    directPlaceId?: string;
                                } | {
                                    /** @enum {string} */
                                    type: "move";
                                    /** Format: uuid */
                                    item: string;
                                    /**
                                     * Format: uuid
                                     * @description 今持っている存在。所在が未記録ならnull
                                     */
                                    from: string | null;
                                    /** Format: uuid */
                                    to: string;
                                    /** @description 対象にする個数。2個以上ある物品では必須で、全部なら今の個数を書く。一部なら、その個数を別の物品として分ける */
                                    count?: number;
                                    /**
                                     * Format: uuid
                                     * @description 同じ持ち主のもとにある、呼称と中身が同じ別の品のID。指定すると、品をその品の個数に足して1つにまとめる。fromとtoには今の持ち主を書く。個数のない品は1個と数える
                                     */
                                    into?: string;
                                    /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                    basis: string;
                                } | {
                                    /** @enum {string} */
                                    type: "revoke";
                                    /** Format: uuid */
                                    person: string;
                                    /** Format: uuid */
                                    storage: string;
                                } | {
                                    /** @enum {string} */
                                    type: "consume";
                                    /** @description 未確定のときだけ照合する消費効果の案。現在地を使うときは申請ごとに指定する */
                                    use?: {
                                        /** @description 満たす欲求のID */
                                        satisfies: string[];
                                        /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                        restore?: {
                                            [key: string]: number;
                                        };
                                        buff?: {
                                            /** @description 消費した本人に残る状態の本文 */
                                            text: string;
                                            /** @description 状態が続く手番数 */
                                            turns: number;
                                        };
                                        /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                        leaves?: string;
                                    };
                                    /**
                                     * Format: uuid
                                     * @description 物品または技能のID。onSelfなら現在地のIDも指定でき、泉や水瓶の水など、そこに備わるものをその場で飲み食いする。場所は減らない
                                     */
                                    id: string;
                                    /** @description 減らす個数。2個以上ある物品では省けず、全部なら今の個数を書く */
                                    count?: number;
                                    /** @description 食べる・飲むなど、消費した物品を本人に作用させる。作用しない物品なら申請を断り、物品は減らない */
                                    onSelf?: boolean;
                                    /** @description 使わずに捨てる。効果も残る品も出さずに無くす。手に持つ品、今いる自分の保管先の品、本人の技能が対象。onSelfとは併用できない */
                                    discard?: boolean;
                                })[];
                                /** @description 対面交換の代価。品を渡す側と代価を払う側のどちらの本人も申請でき、もう一方の承認後に品と代価が同時に移る */
                                payment?: {
                                    /**
                                     * Format: uuid
                                     * @description 代価の系列ID
                                     */
                                    seriesId: string;
                                    /** @description 双方に示す代価の呼称 */
                                    label: string;
                                    /**
                                     * Format: uuid
                                     * @description 代価を払う人物。operationsのmoveで品を受け取る側
                                     */
                                    from: string;
                                    /**
                                     * Format: uuid
                                     * @description 代価を受け取る人物。operationsのmoveで品を渡す側
                                     */
                                    to: string;
                                    count: number;
                                    /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                    basis: string;
                                };
                                /** Format: date-time */
                                deferredUntil?: string;
                                stealth?: boolean;
                                departAloneOnTimeout?: boolean;
                            } | {
                                /** @enum {string} */
                                type: "generate";
                                plans: {
                                    text: string;
                                    /** @description 現在地の説明を変える場合の状態の関係IDと改訂後の全文 */
                                    revisions?: {
                                        /** Format: uuid */
                                        id: string;
                                        text: string;
                                    }[];
                                    /** @description 経験に残したい今回の工程。本文で試みる手段だけを短く書く */
                                    method?: string;
                                    aids?: {
                                        /**
                                         * Format: uuid
                                         * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                         */
                                        id: string;
                                        /**
                                         * @description 使用時はused、成功時だけならsuccess
                                         * @enum {string}
                                         */
                                        when: "used" | "success";
                                        /** @description 品に残る変化。状態を終えるときは省く */
                                        text?: string;
                                    }[];
                                    /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                                    materials?: {
                                        /** Format: uuid */
                                        id: string;
                                        count?: number;
                                        /**
                                         * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                         * @enum {string}
                                         */
                                        purpose?: "payment" | "medium" | "source";
                                        /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                        leaves?: string | null;
                                    }[];
                                    /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                    fumble?: {
                                        text: string;
                                        minutes?: number;
                                        release?: string;
                                    };
                                    /**
                                     * @description craftは通常製作。supplyは現在地からの取り分けが0 SPで成立するときだけ実行する。省略すると自動判定。品を作る操作だけの案に指定する
                                     * @enum {string}
                                     */
                                    intent?: "craft" | "supply";
                                    /** @description この案で成立させる操作。分解して部品を取り出すなど、一つの行為で複数の物を作るときは配列に並べる。案ごとに一回だけ判定し、成功すると全部成立して材料も一度だけ減る */
                                    operation: ({
                                        /** @enum {string} */
                                        type: "create";
                                        label: string;
                                        /** @description 召喚石として成立する場合、呼び出せる個体の呼称 */
                                        summons?: string;
                                        /** @description 完成品を消費したときに本人に生じる変化の案 */
                                        use?: {
                                            /** @description 満たす欲求のID */
                                            satisfies: string[];
                                            /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                            restore?: {
                                                [key: string]: number;
                                            };
                                            buff?: {
                                                /** @description 消費した本人に残る状態の本文 */
                                                text: string;
                                                /** @description 状態が続く手番数 */
                                                turns: number;
                                            };
                                            /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                            leaves?: string;
                                        };
                                        /** @description 身に付けると手持ちに加わる枠数の案 */
                                        carrySlots?: number;
                                        /** @description 個数。数えないまとまりなら省く */
                                        count?: number;
                                        /**
                                         * Format: uuid
                                         * @description 物品を持つ存在。持つ存在の物になる
                                         */
                                        holder: string;
                                        /** @description この物品が成立した根拠。初期設定、または成立した出来事の内容。手紙・掲示・帳面など文字を書いた物品では、書いた本文そのものを書く。この文が物品の文面になり、持つ人と、物品が置かれた場所にいる人が読める */
                                        basis: string;
                                    } | {
                                        /** @enum {string} */
                                        type: "grant";
                                        /** Format: uuid */
                                        person: string;
                                        /** Format: uuid */
                                        storage: string;
                                        /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                        basis: string;
                                        /** @description 初めて登録する保管先の希望枠数。既存の枠数は変更しない */
                                        limitSlots?: number;
                                    } | {
                                        /** @enum {string} */
                                        type: "learn";
                                        /** Format: uuid */
                                        person: string;
                                        text: string;
                                        /** @description 技能の呼び名。成功時に名前欄へ入る。省くと名前欄は空 */
                                        name?: string;
                                        /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                        basis: string;
                                        /** @description 成功時に消費する本人の習得済み技能ID。1件で発展、複数で統合できる */
                                        consumeSkillIds?: string[];
                                    }) | ({
                                        /** @enum {string} */
                                        type: "create";
                                        label: string;
                                        /** @description 召喚石として成立する場合、呼び出せる個体の呼称 */
                                        summons?: string;
                                        /** @description 完成品を消費したときに本人に生じる変化の案 */
                                        use?: {
                                            /** @description 満たす欲求のID */
                                            satisfies: string[];
                                            /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                            restore?: {
                                                [key: string]: number;
                                            };
                                            buff?: {
                                                /** @description 消費した本人に残る状態の本文 */
                                                text: string;
                                                /** @description 状態が続く手番数 */
                                                turns: number;
                                            };
                                            /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                            leaves?: string;
                                        };
                                        /** @description 身に付けると手持ちに加わる枠数の案 */
                                        carrySlots?: number;
                                        /** @description 個数。数えないまとまりなら省く */
                                        count?: number;
                                        /**
                                         * Format: uuid
                                         * @description 物品を持つ存在。持つ存在の物になる
                                         */
                                        holder: string;
                                        /** @description この物品が成立した根拠。初期設定、または成立した出来事の内容。手紙・掲示・帳面など文字を書いた物品では、書いた本文そのものを書く。この文が物品の文面になり、持つ人と、物品が置かれた場所にいる人が読める */
                                        basis: string;
                                    } | {
                                        /** @enum {string} */
                                        type: "grant";
                                        /** Format: uuid */
                                        person: string;
                                        /** Format: uuid */
                                        storage: string;
                                        /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                        basis: string;
                                        /** @description 初めて登録する保管先の希望枠数。既存の枠数は変更しない */
                                        limitSlots?: number;
                                    } | {
                                        /** @enum {string} */
                                        type: "learn";
                                        /** Format: uuid */
                                        person: string;
                                        text: string;
                                        /** @description 技能の呼び名。成功時に名前欄へ入る。省くと名前欄は空 */
                                        name?: string;
                                        /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                        basis: string;
                                        /** @description 成功時に消費する本人の習得済み技能ID。1件で発展、複数で統合できる */
                                        consumeSkillIds?: string[];
                                    })[];
                                }[];
                                /** @description 物品のcreateだけの申請、技能の習得・発展の申請、状態の申請にかける実時間（分）。360分（6時間）まで。成功すると物品・技能・状態はこの時間の後に成立する。60分以上か、requirementsを付けた申請は、ダイスを2回振って低い方の出目を使う */
                                waitMinutes?: number;
                                /** @description 成立の条件を文で書く（例「本人が山頂に着いたら」「鍵を手に入れたら」）。対応する式をwhenConditionに添える。Jevで照合できないときは抽選前に差し戻す */
                                when?: string;
                                whenCondition?: components["schemas"]["WorldConditionExpressionInput"];
                                /** @description 成立に必要な品の呼称と個数。8件まで。現地にいる人が provide で同じ呼称の品を出し、そろうと成立して消費される。by:"action" を付けた要件には行動の呼び名と回数（20回まで）を書く。Jevで照合した行動に成功すると要件1件だけを1回進める */
                                requirements?: {
                                    label: string;
                                    count: number;
                                    /** @enum {string} */
                                    by?: "action";
                                }[];
                                /** @description waitMinutes・when・requirementsで後から成立するとき、その時点で続いている必要のある関係ID（状態・所持・所在）。終わっていれば成立しない。8件まで */
                                premises?: string[];
                                /** @description 依頼の報酬（ADR-190）。growthと一緒に指定する。itemIdは本人の手持ちか、今いる場所の本人の保管先にある品、countは行動1回・品1個あたりに払う個数。予約が立つと、1回あたりの個数×全段の要件の合計が取り置かれる。依頼主以外の人の行動が数えられるたび、品が納められるたびに、その人へ払う。納められた品は報酬を取り置いた所に入り、消費されない。依頼を出した場所にいる人の申請では、対象が何であっても候補に載る。払わなかった分は、成立・取りやめ・取り下げで取り置きが解ける。他の人物を対象にした申請には付けられない */
                                reward?: {
                                    /** Format: uuid */
                                    itemId: string;
                                    count: number;
                                };
                                stages?: {
                                    outcome: {
                                        /** @enum {string} */
                                        kind: "state" | "skill" | "profile" | "item";
                                        text: string;
                                        count?: number;
                                    };
                                    /** @default [] */
                                    needs?: {
                                        label: string;
                                        count: number;
                                        /** @enum {string} */
                                        by?: "action";
                                    }[];
                                    /** @default 0 */
                                    waitMinutes?: number;
                                    when?: {
                                        text: string;
                                        expression: components["schemas"]["WorldConditionExpressionInput"];
                                    };
                                }[];
                                /**
                                 * @description 多段の予約（ADR-190）。技能の習得か物品の製作の1案に付ける。案のtextに始める行為、操作に身に付く技能かできあがる品、stagesに2〜4段の要件と成果を書く。物を育てて品を得るときは、その物を対象にしたstateのgrowthを使う。waitMinutes・when・requirements・premisesとは一緒に指定できない
                                 * @enum {boolean}
                                 */
                                growth?: true;
                            } | {
                                /** @enum {string} */
                                type: "generate";
                                placeItem: {
                                    /**
                                     * Format: uuid
                                     * @description 現在地の説明を指す状態の関係ID
                                     */
                                    relationId: string;
                                    /** @description 描写のどの物を何に使いたいか */
                                    text: string;
                                    /**
                                     * Format: uuid
                                     * @description 対応する現物がすでに分かる場合の物品ID
                                     */
                                    itemId?: string;
                                    /** @description 初めて特定する物を区別できる現在の説明の連続した原文 */
                                    quote?: string;
                                    /** @description 初めて特定する現物の呼称 */
                                    label?: string;
                                    /** @description その物の記述だけを除く必要がある場合の改訂後の説明全文 */
                                    revision?: string;
                                };
                            } | {
                                /** @enum {string} */
                                type: "rename";
                                /** Format: uuid */
                                targetId: string;
                                name: string;
                            } | {
                                /** @enum {string} */
                                type: "clarify";
                                /** Format: uuid */
                                targetId: string;
                                text: string;
                                /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                basis?: string;
                            } | {
                                /** @enum {string} */
                                type: "interpret";
                                /** Format: uuid */
                                targetId: string;
                                text: string;
                            } | {
                                /** @enum {string} */
                                type: "revise-memo";
                                /** Format: uuid */
                                targetId: string;
                                text: string;
                                /** Format: date-time */
                                deferredUntil?: string;
                            } | {
                                /** @enum {string} */
                                type: "increase-count";
                                /** Format: uuid */
                                itemId: string;
                                count: number;
                                text: string;
                                /** @description 現在地の説明を変える場合の状態の関係IDと改訂後の全文 */
                                revisions?: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                }[];
                                /** @description 経験に残したい今回の工程。本文で試みる手段だけを短く書く */
                                method?: string;
                                aids?: {
                                    /**
                                     * Format: uuid
                                     * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                     */
                                    id: string;
                                    /**
                                     * @description 使用時はused、成功時だけならsuccess
                                     * @enum {string}
                                     */
                                    when: "used" | "success";
                                    /** @description 品に残る変化。状態を終えるときは省く */
                                    text?: string;
                                }[];
                                /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                                materials?: {
                                    /** Format: uuid */
                                    id: string;
                                    count?: number;
                                    /**
                                     * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                     * @enum {string}
                                     */
                                    purpose?: "payment" | "medium" | "source";
                                    /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                    leaves?: string | null;
                                }[];
                                /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                fumble?: {
                                    text: string;
                                    minutes?: number;
                                    release?: string;
                                };
                            } | {
                                /** @enum {string} */
                                type: "attach";
                                /** Format: uuid */
                                itemId: string;
                                /** @description この品で増える手持ち枠数の案。未確定のときだけ照合する。入れ物でない品は0 */
                                carrySlots?: number;
                            } | {
                                /** @enum {string} */
                                type: "detach";
                                /** Format: uuid */
                                stateId: string;
                            } | {
                                /** @enum {string} */
                                type: "share-storage";
                                /** Format: uuid */
                                person: string;
                                /** Format: uuid */
                                storage: string;
                                /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                basis: string;
                            } | {
                                /** @enum {string} */
                                type: "state";
                                /** @description 状態を付ける・終える対象。同じ場所の複数人に一度に作用するときは配列に並べる。判定は1回で、成功すると承認した人それぞれに反映する */
                                targetId: string | string[];
                                text: string;
                                description: string;
                                /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                                performed?: string;
                                effects?: {
                                    /** Format: uuid */
                                    targetId: string;
                                    /** @description 対象に残る状態。何も残らないときは空配列 */
                                    states: {
                                        text: string;
                                        /** @description 持続時間（分）。自然終了しない場合はnull */
                                        minutes?: number | null;
                                        release?: string;
                                        commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                        while?: components["schemas"]["WorldConditionExpressionInput"];
                                    }[];
                                    /** @description その対象から消える状態の関係ID */
                                    endStateIds?: string[];
                                }[];
                                /** Format: uuid */
                                stateId?: string;
                                /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                                materials?: {
                                    /** Format: uuid */
                                    id: string;
                                    count?: number;
                                }[];
                                /** Format: uuid */
                                attachedItemId?: string;
                                minutes?: number;
                                /** @enum {boolean} */
                                affectsMovement?: true;
                                commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                /** @enum {string} */
                                feature?: "vehicle";
                                /** @description 物品のcreateだけの申請、技能の習得・発展の申請、状態の申請にかける実時間（分）。360分（6時間）まで。成功すると物品・技能・状態はこの時間の後に成立する。60分以上か、requirementsを付けた申請は、ダイスを2回振って低い方の出目を使う */
                                waitMinutes?: number;
                                /** @description 成立の条件を文で書く（例「本人が山頂に着いたら」「鍵を手に入れたら」）。対応する式をwhenConditionに添える。Jevで照合できないときは抽選前に差し戻す */
                                when?: string;
                                whenCondition?: components["schemas"]["WorldConditionExpressionInput"];
                                /** @description 成立に必要な品の呼称と個数。8件まで。現地にいる人が provide で同じ呼称の品を出し、そろうと成立して消費される。by:"action" を付けた要件には行動の呼び名と回数（20回まで）を書く。Jevで照合した行動に成功すると要件1件だけを1回進める */
                                requirements?: {
                                    label: string;
                                    count: number;
                                    /** @enum {string} */
                                    by?: "action";
                                }[];
                                /** @description waitMinutes・when・requirementsで後から成立するとき、その時点で続いている必要のある関係ID（状態・所持・所在）。終わっていれば成立しない。8件まで */
                                premises?: string[];
                                /** @description 依頼の報酬（ADR-190）。growthと一緒に指定する。itemIdは本人の手持ちか、今いる場所の本人の保管先にある品、countは行動1回・品1個あたりに払う個数。予約が立つと、1回あたりの個数×全段の要件の合計が取り置かれる。依頼主以外の人の行動が数えられるたび、品が納められるたびに、その人へ払う。納められた品は報酬を取り置いた所に入り、消費されない。依頼を出した場所にいる人の申請では、対象が何であっても候補に載る。払わなかった分は、成立・取りやめ・取り下げで取り置きが解ける。他の人物を対象にした申請には付けられない */
                                reward?: {
                                    /** Format: uuid */
                                    itemId: string;
                                    count: number;
                                };
                                stages?: {
                                    outcome: {
                                        /** @enum {string} */
                                        kind: "state" | "skill" | "profile" | "item";
                                        text: string;
                                        count?: number;
                                    };
                                    /** @default [] */
                                    needs?: {
                                        label: string;
                                        count: number;
                                        /** @enum {string} */
                                        by?: "action";
                                    }[];
                                    /** @default 0 */
                                    waitMinutes?: number;
                                    when?: {
                                        text: string;
                                        expression: components["schemas"]["WorldConditionExpressionInput"];
                                    };
                                }[];
                                /**
                                 * @description 多段の予約（ADR-190）。対象を1つ（物、場所、本人、他の登録済みの人物）指定し、textに始める行為、descriptionに育った先の望み、stagesに2〜4段の要件と成果を書く。Jevが照合した行動は誰の申請でも成功時に数える。profileを付けると、望みをプロフィールの項目として育てる。他の人物を対象にすると、その人物が受領で承認したときに予約になる。1つの対象に3件まで。waitMinutes・when・requirements・premises・stateId・minutes・付着・乗り物とは一緒に指定できない
                                 * @enum {boolean}
                                 */
                                growth?: true;
                                /**
                                 * @description 成立した状態を対象の人物のプロフィールの項目として記録する。waitMinutes・when・requirementsのどれかを付けた申請に指定する。他の人物を対象にすると、その人物が受領で承認したときに予約になる。stateIdにプロフィールの項目を指定した置き換えは、指定しなくてもプロフィールとして記録する。1人8件まで
                                 * @enum {boolean}
                                 */
                                profile?: true;
                            } | {
                                /** @enum {string} */
                                type: "state";
                                /** @enum {string} */
                                operation: "end";
                                /** @description 状態を付ける・終える対象。同じ場所の複数人に一度に作用するときは配列に並べる。判定は1回で、成功すると承認した人それぞれに反映する */
                                targetId: string | string[];
                                text: string;
                                endStateIds: string[];
                                description?: string;
                            } | {
                                /** @enum {string} */
                                type: "record-observation";
                                /** Format: uuid */
                                observationId: string;
                                participants?: string[];
                            } | {
                                /** @enum {string} */
                                type: "oppose";
                                text: string;
                                /** @description 対抗の相手。1回の行動で複数の相手に、または同じ相手に続けて働きかけるときは配列に並べる（合計5件まで）。同じIDを並べた数が、その相手へ働きかける回数になる。判定は1回で、並べた数が多いほど厳しくなる */
                                targetId: string | string[];
                                description: string;
                                revisions?: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                }[];
                                /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                                performed?: string;
                                failed?: string;
                                anonymous?: string;
                                effects?: {
                                    /** Format: uuid */
                                    targetId: string;
                                    /** @description 対象に残る状態。何も残らないときは空配列 */
                                    states: {
                                        text: string;
                                        /** @description 持続時間（分）。自然終了しない場合はnull */
                                        minutes?: number | null;
                                        release?: string;
                                        commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                        while?: components["schemas"]["WorldConditionExpressionInput"];
                                    }[];
                                    /** @description その対象から消える状態の関係ID */
                                    endStateIds?: string[];
                                    /** @description 相手に傷を与える試み。残る傷は states に書く。相手が倒れるかは、相手に付いた不利な状態の数で決まる */
                                    damage?: boolean;
                                    separate?: number;
                                    stays?: boolean;
                                    /** Format: uuid */
                                    placeId?: string;
                                    placeName?: string;
                                }[];
                                aids?: {
                                    /**
                                     * Format: uuid
                                     * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                     */
                                    id: string;
                                    /**
                                     * @description 使用時はused、成功時だけならsuccess
                                     * @enum {string}
                                     */
                                    when: "used" | "success";
                                    /** @description 品に残る変化。状態を終えるときは省く */
                                    text?: string;
                                }[];
                                /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                                materials?: {
                                    /** Format: uuid */
                                    id: string;
                                    count?: number;
                                    /**
                                     * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                     * @enum {string}
                                     */
                                    purpose?: "payment" | "medium" | "source";
                                    /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                    leaves?: string | null;
                                }[];
                                /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                fumble?: {
                                    text: string;
                                    minutes?: number;
                                    release?: string;
                                };
                                /** Format: uuid */
                                replacesStateId?: string;
                            } | {
                                /** @enum {string} */
                                type: "law";
                                text: string;
                                /** @description 法則の枠の名前と、選んだID */
                                picks: {
                                    [key: string]: string;
                                };
                                /**
                                 * @description 法則がfreeのときに付ける。SPを使わず抽選もしない
                                 * @enum {boolean}
                                 */
                                free?: true;
                            } | {
                                /** @enum {string} */
                                type: "remove-place-item";
                                revisions?: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                }[];
                                text: string;
                                /** Format: uuid */
                                placeId: string;
                                /** Format: uuid */
                                itemId: string;
                                /** @description 減らす個数。省くと全部 */
                                count?: number;
                            } | {
                                /** @enum {string} */
                                type: "seize";
                                text: string;
                                revisions?: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                }[];
                                /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                                performed?: string;
                                failed?: string;
                                anonymous?: string;
                                effects?: {
                                    /** Format: uuid */
                                    targetId: string;
                                    /** @description 対象に残る状態。何も残らないときは空配列 */
                                    states: {
                                        text: string;
                                        /** @description 持続時間（分）。自然終了しない場合はnull */
                                        minutes?: number | null;
                                        release?: string;
                                        commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                        while?: components["schemas"]["WorldConditionExpressionInput"];
                                    }[];
                                    /** @description その対象から消える状態の関係ID */
                                    endStateIds?: string[];
                                    /** @description 相手に傷を与える試み。残る傷は states に書く。相手が倒れるかは、相手に付いた不利な状態の数で決まる */
                                    damage?: boolean;
                                    separate?: number;
                                    stays?: boolean;
                                    /** Format: uuid */
                                    placeId?: string;
                                    placeName?: string;
                                }[];
                                aids?: {
                                    /**
                                     * Format: uuid
                                     * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                     */
                                    id: string;
                                    /**
                                     * @description 使用時はused、成功時だけならsuccess
                                     * @enum {string}
                                     */
                                    when: "used" | "success";
                                    /** @description 品に残る変化。状態を終えるときは省く */
                                    text?: string;
                                }[];
                                /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                                materials?: {
                                    /** Format: uuid */
                                    id: string;
                                    count?: number;
                                    /**
                                     * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                     * @enum {string}
                                     */
                                    purpose?: "payment" | "medium" | "source";
                                    /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                    leaves?: string | null;
                                }[];
                                /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                fumble?: {
                                    text: string;
                                    minutes?: number;
                                    release?: string;
                                };
                                operation: {
                                    /** @enum {string} */
                                    type: "move";
                                    /** Format: uuid */
                                    item: string;
                                    /** Format: uuid */
                                    from: string;
                                    /** Format: uuid */
                                    to: string;
                                    /** @description 対象にする個数。2個以上ある物品では必須で、全部なら今の個数を書く。一部なら、その個数を別の物品として分ける */
                                    count?: number;
                                    /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                    basis: string;
                                };
                                stealth?: boolean;
                            };
                            /** @description 予約のID（pendingStatesのreservationId）と要件の番号（index）で、進める要件を1件に絞る。指定しなければ、Jevが行動に最も合うと判断した1件が対象。同点なら候補順で選ぶ。要件に合う行動がダイス判定に成功したときだけ1回と数える。数えたかどうかと理由はadvanced.messageに出る。状態、1案の製作・習得・取り寄せに指定でき、when・requirementsを付けた申請には指定できない */
                            advances?: {
                                /** Format: uuid */
                                reservationId: string;
                                requirement: number;
                            };
                            expectedSp: number;
                            dependencies: {
                                key: string;
                                version: number;
                            }[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "observe";
                            /** Format: uuid */
                            targetId?: string;
                            text?: string;
                            /**
                             * @description 読む記録の種類。省くと、対象にある記録をすべて読む
                             * @enum {string}
                             */
                            record?: "description" | "states" | "items";
                            query?: {
                                /** @enum {string} */
                                kind: "surroundings";
                                /** Format: uuid */
                                vehicleAfter?: string;
                                /** Format: uuid */
                                passengerAfter?: string;
                            } | {
                                /** @enum {string} */
                                kind: "self";
                            } | {
                                /** @enum {string} */
                                kind: "subject";
                                /** Format: uuid */
                                targetId: string;
                            } | {
                                /** @enum {string} */
                                kind: "seek";
                            };
                            dependencies: {
                                key: string;
                                version: number;
                            }[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            /** Format: uuid */
                            targetId: string;
                            /** @enum {string} */
                            command: "draw-table-edit";
                            fromPublished?: boolean;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            /** Format: uuid */
                            targetId: string;
                            /** @enum {string} */
                            command: "draw-table-show";
                            /** @enum {string} */
                            view: "draft" | "published";
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            /** Format: uuid */
                            targetId: string;
                            revision: number;
                            /** @enum {string} */
                            command: "draw-table-settings";
                            description: string;
                            price: {
                                /**
                                 * Format: uuid
                                 * @description 代価を受け取る保管先。省くと、持っていれば引ける条件になり、品は渡さない
                                 */
                                storageId?: string;
                                /** Format: uuid */
                                paymentSeriesId: string;
                                paymentLabel: string;
                                count: number;
                            } | null;
                            /** @description 在庫の景品の残りがこの回数分以下になった抽選で、管理者へお知らせを送る。省くと送らない */
                            lowStock?: number;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            /** Format: uuid */
                            targetId: string;
                            revision: number;
                            /** @enum {string} */
                            command: "draw-table-put";
                            /** Format: uuid */
                            entryId?: string;
                            weight?: number;
                            result: {
                                /** @enum {string} */
                                kind: "item";
                                label: string;
                                /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                                summons?: string;
                            } | {
                                /** @enum {string} */
                                kind: "skill";
                                text: string;
                            } | {
                                /** @enum {string} */
                                kind: "message";
                                text: string;
                            } | {
                                /** @enum {string} */
                                kind: "stock";
                                /** Format: uuid */
                                storageId: string;
                                /** Format: uuid */
                                itemId: string;
                                count: number;
                            };
                            /** @description 当たった後に景品を得るための試み。指定すると、当たった人の技能と持ち物を材料にダイスを振り、成功したときだけ景品を渡す */
                            attempt?: string;
                            /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                            fumble?: {
                                text: string;
                                minutes?: number;
                                release?: string;
                            };
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            /** Format: uuid */
                            targetId: string;
                            revision: number;
                            /** @enum {string} */
                            command: "draw-table-remove";
                            /** Format: uuid */
                            entryId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            /** Format: uuid */
                            targetId: string;
                            revision: number;
                            /** @enum {string} */
                            command: "draw-table-publish";
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "storage-list";
                            /** Format: uuid */
                            after?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** Format: uuid */
                            storageId: string;
                            /** @enum {string} */
                            command: "storage-post";
                            /**
                             * Format: uuid
                             * @description 保管先の中の品（登録者だけ）か、手元の品（保管先へ移して預ける）
                             */
                            itemId: string;
                            allocations: {
                                count: number;
                                /** Format: uuid */
                                recipientId?: string;
                            }[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** Format: uuid */
                            storageId: string;
                            /** @enum {string} */
                            command: "storage-offers";
                            /** Format: uuid */
                            after?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** Format: uuid */
                            storageId: string;
                            /** @enum {string} */
                            command: "storage-claim";
                            /** Format: uuid */
                            allocationId: string;
                            count: number;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** Format: uuid */
                            storageId: string;
                            /** @enum {string} */
                            command: "storage-withdraw";
                            /** Format: uuid */
                            allocationId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** Format: uuid */
                            storageId: string;
                            /** @enum {string} */
                            command: "storage-history";
                            /** Format: uuid */
                            after?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** Format: uuid */
                            storageId: string;
                            /** @enum {string} */
                            command: "storage-relocate";
                            /** Format: uuid */
                            placeId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "blueprint-templates";
                            /** Format: uuid */
                            after?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "blueprint-propose";
                            plan: {
                                /** Format: uuid */
                                templateId: string;
                                /** Format: uuid */
                                placeId: string;
                                /** Format: uuid */
                                keeperId: string;
                                description: string;
                                /** @description 建屋か保管先を設置する設計図で、規模と用途に見合う希望の保管枠数 */
                                storageLimitSlots?: number;
                                product?: {
                                    /** @description 完成品の名前。labelSourceId を指定するときは省く */
                                    label?: string;
                                    /**
                                     * Format: uuid
                                     * @description 完成時に名前を1件引く固定表を持つ対象。自分が管理し、候補が物品だけで代価のない公開済みの表に限る
                                     */
                                    labelSourceId?: string;
                                    /**
                                     * Format: uuid
                                     * @description 完成品に同じ抽選を付ける元の対象。自分が管理する公開済みの固定表に限る
                                     */
                                    drawSourceId?: string;
                                };
                                building?: {
                                    label: string;
                                    materials?: {
                                        label: string;
                                        count: number;
                                        /** @enum {string} */
                                        usage: "consume" | "tool";
                                    }[];
                                };
                                shop?: {
                                    stock: {
                                        /** Format: uuid */
                                        itemId: string;
                                        count: number;
                                        /**
                                         * Format: uuid
                                         * @description 代価の系列ID。省くと、系列によらずpaymentLabelに合う品を代価に受ける（ADR-191）
                                         */
                                        paymentSeriesId?: string;
                                        paymentLabel: string;
                                        paymentCount: number;
                                        text: string;
                                        stockCount: number;
                                    }[];
                                };
                            };
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "blueprint-list";
                            /** Format: uuid */
                            after?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "blueprint-show";
                            /** Format: uuid */
                            questId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "blueprint-consent";
                            /** Format: uuid */
                            questId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "blueprint-start";
                            /** Format: uuid */
                            questId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "provide";
                            /**
                             * Format: uuid
                             * @description 材料を集めている予約（設計図の段階か状態）
                             */
                            reservationId: string;
                            requirement: number;
                            /** Format: uuid */
                            itemId: string;
                            count: number;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "blueprint-cancel";
                            /** Format: uuid */
                            questId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "home-set";
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "base-configure";
                            /**
                             * Format: uuid
                             * @description 本人が保管先に登録した場所か、設置した家具
                             */
                            placeId: string;
                            /**
                             * @description openは誰でも、invitedは許可した人物と登録者だけが入れて、預けられる
                             * @enum {string}
                             */
                            access?: "open" | "invited";
                            /** @description この場所に直接いられる人数。nullで上限をなくす。場所だけ */
                            capacity?: number | null;
                            /** @description 外から入るたびに払わせる系列品と個数。nullでなくす。場所だけ */
                            fee?: {
                                /**
                                 * Format: uuid
                                 * @description 入場料にする系列品。本人の手持ちから選ぶ
                                 */
                                itemId: string;
                                count: number;
                                /** @description trueなら、持っていれば入れて、品は引かない */
                                keep?: boolean;
                            } | null;
                            /** @description 登録者以外が預けられる宛先。publicは誰でも、addressedは指定した人物だけが受け取れる。空にすると預けられない */
                            pickup?: ("public" | "addressed")[];
                            /** @description trueなら、登録者以外も、この場所にいる間、ここに置かれた品を自分のために使える。持ち出しはできない。場所だけ */
                            consume?: boolean;
                            /** @description 入れて、預けられる人物の一覧。指定すると置き換わる */
                            allow?: string[];
                            /** @description 出入りと預け入れを禁じる人物の一覧。指定すると置き換わる */
                            ban?: string[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "vehicle-request-control";
                            /** Format: uuid */
                            vehicleId: string;
                            oppose?: boolean;
                            /** Format: uuid */
                            applicationId?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "vehicle-board";
                            /** Format: uuid */
                            vehicleId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "vehicle-leave";
                            /** Format: uuid */
                            vehicleId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "vehicle-travel";
                            /** Format: uuid */
                            vehicleId: string;
                            /** Format: uuid */
                            destinationId: string;
                        } | {
                            text: string;
                            effect?: {
                                revisions?: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                }[];
                                /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                                performed?: string;
                                failed?: string;
                                anonymous?: string;
                                effects?: {
                                    /** Format: uuid */
                                    targetId: string;
                                    /** @description 対象に残る状態。何も残らないときは空配列 */
                                    states: {
                                        text: string;
                                        /** @description 持続時間（分）。自然終了しない場合はnull */
                                        minutes?: number | null;
                                        release?: string;
                                        commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                        while?: components["schemas"]["WorldConditionExpressionInput"];
                                    }[];
                                    /** @description その対象から消える状態の関係ID */
                                    endStateIds?: string[];
                                    /** @description 相手に傷を与える試み。残る傷は states に書く。相手が倒れるかは、相手に付いた不利な状態の数で決まる */
                                    damage?: boolean;
                                    separate?: number;
                                    stays?: boolean;
                                    /** Format: uuid */
                                    placeId?: string;
                                    placeName?: string;
                                }[];
                                aids?: {
                                    /**
                                     * Format: uuid
                                     * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                     */
                                    id: string;
                                    /**
                                     * @description 使用時はused、成功時だけならsuccess
                                     * @enum {string}
                                     */
                                    when: "used" | "success";
                                    /** @description 品に残る変化。状態を終えるときは省く */
                                    text?: string;
                                }[];
                                /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                                materials?: {
                                    /** Format: uuid */
                                    id: string;
                                    count?: number;
                                    /**
                                     * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                     * @enum {string}
                                     */
                                    purpose?: "payment" | "medium" | "source";
                                    /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                    leaves?: string | null;
                                }[];
                                /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                fumble?: {
                                    text: string;
                                    minutes?: number;
                                    release?: string;
                                };
                                /** @description その場の存在、または同席している出現個体のID。複数に働きかけるときは配列 */
                                targetId: string | string[];
                                /** @description 後から対象を調べて観察できる状態 */
                                state: string;
                                /**
                                 * Format: uuid
                                 * @description 同じ性質について置き換える既存状態のID
                                 */
                                replacesStateId?: string;
                            };
                            departs?: boolean;
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "npc-action";
                            /** Format: uuid */
                            npcId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "start";
                            /**
                             * Format: uuid
                             * @description 掲示板で受注する依頼のID
                             */
                            reservationId?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "draw-configure";
                            /** Format: uuid */
                            targetId: string;
                            /** @description この抽選器から繰り返し得られる結果の範囲 */
                            description: string;
                            /** @description 説明式の抽選器で設定者が用意する非公開の景品候補。各候補を同じ確率で引く */
                            candidates?: ({
                                /** @enum {string} */
                                kind: "item";
                                label: string;
                                /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                                summons?: string;
                            } | {
                                /** @enum {string} */
                                kind: "skill";
                                text: string;
                            })[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "draw";
                            /** Format: uuid */
                            targetId: string;
                            /** Format: uuid */
                            versionId?: string;
                            /** Format: uuid */
                            paymentItemId?: string;
                            /** @description 同席者に伝える行動の描写 */
                            text?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "search";
                            query: ({
                                /** @enum {string} */
                                kind: "surroundings";
                                /** Format: uuid */
                                vehicleAfter?: string;
                                /** Format: uuid */
                                passengerAfter?: string;
                            } | {
                                /** @enum {string} */
                                kind: "self";
                            } | {
                                /** @enum {string} */
                                kind: "memos";
                                /** Format: uuid */
                                targetId?: string;
                                text?: string;
                            } | {
                                /** @enum {string} */
                                kind: "history";
                                /** Format: uuid */
                                targetId?: string;
                                /** Format: uuid */
                                before?: string;
                            } | {
                                /** @enum {string} */
                                kind: "subject";
                                /** Format: uuid */
                                targetId: string;
                            }) | {
                                /** @enum {string} */
                                kind: "belongings";
                            };
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "contact";
                            /** Format: uuid */
                            targetId: string;
                            /** @description 合流先の同席者へ、合流と同時に届けるコメント */
                            text?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "team-invite" | "team-follow";
                            /** Format: uuid */
                            targetId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "team-join";
                            /** Format: uuid */
                            teamId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "team-status" | "team-leave" | "team-stay";
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "companion-request";
                            /** Format: uuid */
                            targetId: string;
                            text: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "companion-follow" | "companion-wait" | "companion-return" | "companion-dismiss";
                            /** Format: uuid */
                            targetId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "companion-move" | "companion-home";
                            /** Format: uuid */
                            targetId: string;
                            /** Format: uuid */
                            placeId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "companion-status";
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "say";
                            text: string;
                            /** @enum {string} */
                            mode?: "voice" | "nonverbal";
                            /** @default [] */
                            instantNpcs?: (string | {
                                name: string;
                                description: string;
                                /** @description 登場時に持つ品の呼称と個数。申請者の手持ちと同じ呼称の系列品には同じ系列を使う */
                                items?: {
                                    label: string;
                                    count: number;
                                }[];
                            })[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "memo";
                            text: string;
                            /** @default [] */
                            participants?: string[];
                            /** Format: date-time */
                            deferredUntil?: string;
                            dependencies: {
                                key: string;
                                version: number;
                            }[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "promote-npc";
                            /** Format: uuid */
                            sourceRequestId: string;
                            npcIndex: number;
                            description: string;
                            profile?: {
                                /** @description 確定した公開情報として人物像に加える文の案 */
                                additions?: {
                                    text: string;
                                    /** @description 出現時の説明、本人の行動、観測した結果に含まれる根拠の原文 */
                                    basis: string;
                                }[];
                                /** @description 本人が使える技能と適用範囲の案 */
                                skills?: {
                                    text: string;
                                    /** @description 出現時の説明、本人の行動、観測した結果に含まれる根拠の原文 */
                                    basis: string;
                                }[];
                            };
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "explore";
                            /**
                             * Format: uuid
                             * @description 本人が今回使う公開中の拡張法則ID。未指定なら通常の申請
                             */
                            lawId?: string;
                            /**
                             * Format: uuid
                             * @description 確認した内容の改訂を検出する値。旧版の指定には使えない
                             */
                            lawRevision?: string;
                            /** @description 新しい場所の様子と、接続元からの行き方 */
                            text: string;
                            geography?: {
                                /** @description 出発地点から新しい場所へ通じる道の描写 */
                                route: string;
                                /** @description 到着地点で初めて見える様子 */
                                description: string;
                                /** @description toId へ続く道を提案する場合の描写 */
                                exit?: string;
                                /** @description 接続元に含まれる場所か */
                                partOf?: boolean;
                                /** @description 所属する地域の系統名 */
                                series?: string;
                                /** @description 隣接する既知の場所へ通じる近道と、その道の描写 */
                                links?: {
                                    /** Format: uuid */
                                    targetId: string;
                                    text: string;
                                }[];
                                /** @description 特別な手段がなければ着けない場所の、通行の条件。入る人が条件を満たすときだけ通れ、戻りは条件なしで通れる */
                                passage?: {
                                    /** @description 通るのに要る手段。例: 空を飛べること */
                                    requires: string;
                                    /**
                                     * Format: uuid
                                     * @description その条件を満たす、本人の技能・状態・品か、同じ場所にある乗り物のID
                                     */
                                    meansId: string;
                                };
                            };
                            /** @description 新しい場所の呼び名 */
                            label: string;
                            /**
                             * Format: uuid
                             * @description 接続元の場所。本人の現在の所在地にある場所。探索でつながる先は戻り道を含めて各場所12か所まで
                             */
                            fromId: string;
                            /**
                             * Format: uuid
                             * @description 新しい場所の先で道がつながる既存の場所。既に12か所以上とつながる場所は指定できない。行き止まりの奥から先へ進むときは、行き止まりの外の場所を指定する
                             */
                            toId?: string;
                            dependencies: {
                                key: string;
                                version: number;
                            }[];
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "receive";
                            /** Format: uuid */
                            applicationId: string;
                            accept: boolean;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "comment";
                            text: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "applications";
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "withdraw";
                            /** Format: uuid */
                            applicationId?: string;
                            /**
                             * Format: uuid
                             * @description provideで取り置いた本人の品の取り置きID
                             */
                            contributionId?: string;
                            /**
                             * Format: uuid
                             * @description 辞退する掲示板の依頼または取り下げる予約のID（pendingStatesのreservationId）。予約を立てた本人か、予約の対象の人物が指定できる。取り置き中の品は提供した人に戻り、成立済みの段はそのまま残る
                             */
                            reservationId?: string;
                        } | {
                            /** Format: uuid */
                            storageId: string;
                            /** Format: uuid */
                            itemId: string;
                            count: number;
                            /**
                             * Format: uuid
                             * @description 代価の系列ID。省くと、系列によらずpaymentLabelに合う品を代価に受ける（ADR-191）
                             */
                            paymentSeriesId?: string;
                            paymentLabel: string;
                            paymentCount: number;
                            text: string;
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "offer";
                        } | {
                            count: number;
                            paymentLabel: string;
                            paymentCount: number;
                            /** Format: uuid */
                            buyerId: string;
                            itemLabel: string;
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "offer-exchange";
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "demand";
                            /**
                             * Format: uuid
                             * @description 本人が今回使う公開中の拡張法則ID。未指定なら通常の申請
                             */
                            lawId?: string;
                            /**
                             * Format: uuid
                             * @description 確認した内容の改訂を検出する値。旧版の指定には使えない
                             */
                            lawRevision?: string;
                            /** Format: uuid */
                            targetId: string;
                            text: string;
                            terms: {
                                /** @enum {string} */
                                kind: "trade";
                                itemLabel: string;
                                count: number;
                                paymentLabel: string;
                                /** @description 会話で照合する代価の総数。売買の向きにかかわらず、申請時に指定する */
                                paymentCount?: number;
                                buy: boolean;
                                offerRecordId?: string;
                            } | {
                                /** @enum {string} */
                                kind: "work";
                                purpose: string;
                                terms?: string;
                                completion: string;
                                proof?: {
                                    /** @enum {string} */
                                    kind: "item";
                                    /** Format: uuid */
                                    toId: string;
                                    label: string;
                                    count?: number;
                                } | {
                                    /** @enum {string} */
                                    kind: "report";
                                    /** Format: uuid */
                                    toId: string;
                                };
                                /** Format: uuid */
                                orderTaskId?: string;
                            } | {
                                /** @enum {string} */
                                kind: "action";
                                action: string;
                            };
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "exchange";
                            /** Format: uuid */
                            offerId: string;
                            /** Format: uuid */
                            paymentItemId: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "end-turn";
                            /** Format: uuid */
                            to?: string;
                        } | {
                            /** Format: uuid */
                            requestId: string;
                            references?: {
                                [key: string]: string;
                            };
                            /** @enum {string} */
                            command: "leave" | "finish";
                            /** @description 残る同席者へ、退出と同時に届けるコメント */
                            text?: string;
                        };
                        terms?: boolean;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @description この申請で消費するSPの上限 */
                            expectedSp?: number;
                            /** @enum {string} */
                            chargeWhen?: "never" | "new-roll" | "review-saved" | "draw-saved";
                            /**
                             * Format: uuid
                             * @description 抽選器の公開版
                             */
                            versionId?: string;
                            /** @description provideで、その品から今出せる数と出せない理由 */
                            provision?: {
                                maxCount: number;
                                remaining?: number;
                                totalCount?: number;
                                reservedCount?: number;
                                /** Format: uuid */
                                heldBy?: string;
                                reason?: {
                                    code: string;
                                    message: string;
                                };
                                completionBlock?: {
                                    code: string;
                                    message: string;
                                };
                            };
                            /** @description stateで付く状態の期限の目安 */
                            stateDuration?: {
                                /** @description 指定した分数。この長さが期限になる */
                                minutes?: number;
                                message: string;
                            };
                            fields: {
                                slot: string;
                                label: string;
                                optional: boolean;
                                /** @enum {string} */
                                input?: "text";
                                options: {
                                    id: string;
                                    label: string;
                                    detail?: string;
                                }[];
                            }[];
                            evidence: {
                                id: string;
                                label: string;
                                detail?: string;
                                /** @enum {string} */
                                kind?: "item" | "state" | "skill" | "experience" | "record";
                                sourceVersion?: string;
                                tags?: string[];
                                category?: string;
                                bookmarked?: boolean;
                                summarizableText?: string;
                                cost?: {
                                    usedBytes: number;
                                    materialBytes: number;
                                };
                                reason?: string;
                                required?: boolean;
                            }[];
                            /** Format: uuid */
                            nextEvidence?: string;
                            /** @enum {string} */
                            experienceState?: "unavailable";
                            ready: boolean;
                            notes?: string[];
                            summary?: string;
                            revision?: string;
                            usedBytes: number;
                            limitBytes: number;
                            materialBytes: number;
                            materialLimitBytes: number;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                            blockingStates?: {
                                /** Format: uuid */
                                stateId: string;
                                shortId: string;
                                text: string;
                                until?: number;
                            }[];
                            capacity?: {
                                /** Format: uuid */
                                holderId: string;
                                usedSlots: number;
                                limitSlots: number;
                                projectedSlots: number;
                            };
                            item?: {
                                /** Format: uuid */
                                itemId: string;
                                requestedCount: number;
                                maxAcceptableCount: number;
                            };
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/session/quote": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "apply";
                        /**
                         * Format: uuid
                         * @description 本人が今回使う公開中の拡張法則ID。未指定なら通常の申請
                         */
                        lawId?: string;
                        /**
                         * Format: uuid
                         * @description 確認した内容の改訂を検出する値。旧版の指定には使えない
                         */
                        lawRevision?: string;
                        action: {
                            /** @enum {string} */
                            type: "summon";
                            /** Format: uuid */
                            itemId: string;
                        } | {
                            /** @enum {string} */
                            type: "direct";
                            text: string;
                            operations: ({
                                /** @enum {string} */
                                type: "locate";
                                /** Format: uuid */
                                subjectId: string;
                                text: string;
                                aboutIds: string[];
                                /**
                                 * Format: uuid
                                 * @description 直接滞在する具体的な場所。複数の場所を参照するときに指定する
                                 */
                                directPlaceId?: string;
                            } | {
                                /** @enum {string} */
                                type: "move";
                                /** Format: uuid */
                                item: string;
                                /**
                                 * Format: uuid
                                 * @description 今持っている存在。所在が未記録ならnull
                                 */
                                from: string | null;
                                /** Format: uuid */
                                to: string;
                                /** @description 対象にする個数。2個以上ある物品では必須で、全部なら今の個数を書く。一部なら、その個数を別の物品として分ける */
                                count?: number;
                                /**
                                 * Format: uuid
                                 * @description 同じ持ち主のもとにある、呼称と中身が同じ別の品のID。指定すると、品をその品の個数に足して1つにまとめる。fromとtoには今の持ち主を書く。個数のない品は1個と数える
                                 */
                                into?: string;
                                /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                basis: string;
                            } | {
                                /** @enum {string} */
                                type: "revoke";
                                /** Format: uuid */
                                person: string;
                                /** Format: uuid */
                                storage: string;
                            } | {
                                /** @enum {string} */
                                type: "consume";
                                /** @description 未確定のときだけ照合する消費効果の案。現在地を使うときは申請ごとに指定する */
                                use?: {
                                    /** @description 満たす欲求のID */
                                    satisfies: string[];
                                    /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                    restore?: {
                                        [key: string]: number;
                                    };
                                    buff?: {
                                        /** @description 消費した本人に残る状態の本文 */
                                        text: string;
                                        /** @description 状態が続く手番数 */
                                        turns: number;
                                    };
                                    /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                    leaves?: string;
                                };
                                /**
                                 * Format: uuid
                                 * @description 物品または技能のID。onSelfなら現在地のIDも指定でき、泉や水瓶の水など、そこに備わるものをその場で飲み食いする。場所は減らない
                                 */
                                id: string;
                                /** @description 減らす個数。2個以上ある物品では省けず、全部なら今の個数を書く */
                                count?: number;
                                /** @description 食べる・飲むなど、消費した物品を本人に作用させる。作用しない物品なら申請を断り、物品は減らない */
                                onSelf?: boolean;
                                /** @description 使わずに捨てる。効果も残る品も出さずに無くす。手に持つ品、今いる自分の保管先の品、本人の技能が対象。onSelfとは併用できない */
                                discard?: boolean;
                            })[];
                            /** @description 対面交換の代価。品を渡す側と代価を払う側のどちらの本人も申請でき、もう一方の承認後に品と代価が同時に移る */
                            payment?: {
                                /**
                                 * Format: uuid
                                 * @description 代価の系列ID
                                 */
                                seriesId: string;
                                /** @description 双方に示す代価の呼称 */
                                label: string;
                                /**
                                 * Format: uuid
                                 * @description 代価を払う人物。operationsのmoveで品を受け取る側
                                 */
                                from: string;
                                /**
                                 * Format: uuid
                                 * @description 代価を受け取る人物。operationsのmoveで品を渡す側
                                 */
                                to: string;
                                count: number;
                                /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                basis: string;
                            };
                            /** Format: date-time */
                            deferredUntil?: string;
                            stealth?: boolean;
                            departAloneOnTimeout?: boolean;
                        } | {
                            /** @enum {string} */
                            type: "generate";
                            plans: {
                                text: string;
                                /** @description 現在地の説明を変える場合の状態の関係IDと改訂後の全文 */
                                revisions?: {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                }[];
                                /** @description 経験に残したい今回の工程。本文で試みる手段だけを短く書く */
                                method?: string;
                                aids?: {
                                    /**
                                     * Format: uuid
                                     * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                     */
                                    id: string;
                                    /**
                                     * @description 使用時はused、成功時だけならsuccess
                                     * @enum {string}
                                     */
                                    when: "used" | "success";
                                    /** @description 品に残る変化。状態を終えるときは省く */
                                    text?: string;
                                }[];
                                /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                                materials?: {
                                    /** Format: uuid */
                                    id: string;
                                    count?: number;
                                    /**
                                     * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                     * @enum {string}
                                     */
                                    purpose?: "payment" | "medium" | "source";
                                    /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                    leaves?: string | null;
                                }[];
                                /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                fumble?: {
                                    text: string;
                                    minutes?: number;
                                    release?: string;
                                };
                                /**
                                 * @description craftは通常製作。supplyは現在地からの取り分けが0 SPで成立するときだけ実行する。省略すると自動判定。品を作る操作だけの案に指定する
                                 * @enum {string}
                                 */
                                intent?: "craft" | "supply";
                                /** @description この案で成立させる操作。分解して部品を取り出すなど、一つの行為で複数の物を作るときは配列に並べる。案ごとに一回だけ判定し、成功すると全部成立して材料も一度だけ減る */
                                operation: ({
                                    /** @enum {string} */
                                    type: "create";
                                    label: string;
                                    /** @description 召喚石として成立する場合、呼び出せる個体の呼称 */
                                    summons?: string;
                                    /** @description 完成品を消費したときに本人に生じる変化の案 */
                                    use?: {
                                        /** @description 満たす欲求のID */
                                        satisfies: string[];
                                        /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                        restore?: {
                                            [key: string]: number;
                                        };
                                        buff?: {
                                            /** @description 消費した本人に残る状態の本文 */
                                            text: string;
                                            /** @description 状態が続く手番数 */
                                            turns: number;
                                        };
                                        /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                        leaves?: string;
                                    };
                                    /** @description 身に付けると手持ちに加わる枠数の案 */
                                    carrySlots?: number;
                                    /** @description 個数。数えないまとまりなら省く */
                                    count?: number;
                                    /**
                                     * Format: uuid
                                     * @description 物品を持つ存在。持つ存在の物になる
                                     */
                                    holder: string;
                                    /** @description この物品が成立した根拠。初期設定、または成立した出来事の内容。手紙・掲示・帳面など文字を書いた物品では、書いた本文そのものを書く。この文が物品の文面になり、持つ人と、物品が置かれた場所にいる人が読める */
                                    basis: string;
                                } | {
                                    /** @enum {string} */
                                    type: "grant";
                                    /** Format: uuid */
                                    person: string;
                                    /** Format: uuid */
                                    storage: string;
                                    /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                    basis: string;
                                    /** @description 初めて登録する保管先の希望枠数。既存の枠数は変更しない */
                                    limitSlots?: number;
                                } | {
                                    /** @enum {string} */
                                    type: "learn";
                                    /** Format: uuid */
                                    person: string;
                                    text: string;
                                    /** @description 技能の呼び名。成功時に名前欄へ入る。省くと名前欄は空 */
                                    name?: string;
                                    /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                    basis: string;
                                    /** @description 成功時に消費する本人の習得済み技能ID。1件で発展、複数で統合できる */
                                    consumeSkillIds?: string[];
                                }) | ({
                                    /** @enum {string} */
                                    type: "create";
                                    label: string;
                                    /** @description 召喚石として成立する場合、呼び出せる個体の呼称 */
                                    summons?: string;
                                    /** @description 完成品を消費したときに本人に生じる変化の案 */
                                    use?: {
                                        /** @description 満たす欲求のID */
                                        satisfies: string[];
                                        /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                        restore?: {
                                            [key: string]: number;
                                        };
                                        buff?: {
                                            /** @description 消費した本人に残る状態の本文 */
                                            text: string;
                                            /** @description 状態が続く手番数 */
                                            turns: number;
                                        };
                                        /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                        leaves?: string;
                                    };
                                    /** @description 身に付けると手持ちに加わる枠数の案 */
                                    carrySlots?: number;
                                    /** @description 個数。数えないまとまりなら省く */
                                    count?: number;
                                    /**
                                     * Format: uuid
                                     * @description 物品を持つ存在。持つ存在の物になる
                                     */
                                    holder: string;
                                    /** @description この物品が成立した根拠。初期設定、または成立した出来事の内容。手紙・掲示・帳面など文字を書いた物品では、書いた本文そのものを書く。この文が物品の文面になり、持つ人と、物品が置かれた場所にいる人が読める */
                                    basis: string;
                                } | {
                                    /** @enum {string} */
                                    type: "grant";
                                    /** Format: uuid */
                                    person: string;
                                    /** Format: uuid */
                                    storage: string;
                                    /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                    basis: string;
                                    /** @description 初めて登録する保管先の希望枠数。既存の枠数は変更しない */
                                    limitSlots?: number;
                                } | {
                                    /** @enum {string} */
                                    type: "learn";
                                    /** Format: uuid */
                                    person: string;
                                    text: string;
                                    /** @description 技能の呼び名。成功時に名前欄へ入る。省くと名前欄は空 */
                                    name?: string;
                                    /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                    basis: string;
                                    /** @description 成功時に消費する本人の習得済み技能ID。1件で発展、複数で統合できる */
                                    consumeSkillIds?: string[];
                                })[];
                            }[];
                            /** @description 物品のcreateだけの申請、技能の習得・発展の申請、状態の申請にかける実時間（分）。360分（6時間）まで。成功すると物品・技能・状態はこの時間の後に成立する。60分以上か、requirementsを付けた申請は、ダイスを2回振って低い方の出目を使う */
                            waitMinutes?: number;
                            /** @description 成立の条件を文で書く（例「本人が山頂に着いたら」「鍵を手に入れたら」）。対応する式をwhenConditionに添える。Jevで照合できないときは抽選前に差し戻す */
                            when?: string;
                            whenCondition?: components["schemas"]["WorldConditionExpressionInput"];
                            /** @description 成立に必要な品の呼称と個数。8件まで。現地にいる人が provide で同じ呼称の品を出し、そろうと成立して消費される。by:"action" を付けた要件には行動の呼び名と回数（20回まで）を書く。Jevで照合した行動に成功すると要件1件だけを1回進める */
                            requirements?: {
                                label: string;
                                count: number;
                                /** @enum {string} */
                                by?: "action";
                            }[];
                            /** @description waitMinutes・when・requirementsで後から成立するとき、その時点で続いている必要のある関係ID（状態・所持・所在）。終わっていれば成立しない。8件まで */
                            premises?: string[];
                            /** @description 依頼の報酬（ADR-190）。growthと一緒に指定する。itemIdは本人の手持ちか、今いる場所の本人の保管先にある品、countは行動1回・品1個あたりに払う個数。予約が立つと、1回あたりの個数×全段の要件の合計が取り置かれる。依頼主以外の人の行動が数えられるたび、品が納められるたびに、その人へ払う。納められた品は報酬を取り置いた所に入り、消費されない。依頼を出した場所にいる人の申請では、対象が何であっても候補に載る。払わなかった分は、成立・取りやめ・取り下げで取り置きが解ける。他の人物を対象にした申請には付けられない */
                            reward?: {
                                /** Format: uuid */
                                itemId: string;
                                count: number;
                            };
                            stages?: {
                                outcome: {
                                    /** @enum {string} */
                                    kind: "state" | "skill" | "profile" | "item";
                                    text: string;
                                    count?: number;
                                };
                                /** @default [] */
                                needs?: {
                                    label: string;
                                    count: number;
                                    /** @enum {string} */
                                    by?: "action";
                                }[];
                                /** @default 0 */
                                waitMinutes?: number;
                                when?: {
                                    text: string;
                                    expression: components["schemas"]["WorldConditionExpressionInput"];
                                };
                            }[];
                            /**
                             * @description 多段の予約（ADR-190）。技能の習得か物品の製作の1案に付ける。案のtextに始める行為、操作に身に付く技能かできあがる品、stagesに2〜4段の要件と成果を書く。物を育てて品を得るときは、その物を対象にしたstateのgrowthを使う。waitMinutes・when・requirements・premisesとは一緒に指定できない
                             * @enum {boolean}
                             */
                            growth?: true;
                        } | {
                            /** @enum {string} */
                            type: "generate";
                            placeItem: {
                                /**
                                 * Format: uuid
                                 * @description 現在地の説明を指す状態の関係ID
                                 */
                                relationId: string;
                                /** @description 描写のどの物を何に使いたいか */
                                text: string;
                                /**
                                 * Format: uuid
                                 * @description 対応する現物がすでに分かる場合の物品ID
                                 */
                                itemId?: string;
                                /** @description 初めて特定する物を区別できる現在の説明の連続した原文 */
                                quote?: string;
                                /** @description 初めて特定する現物の呼称 */
                                label?: string;
                                /** @description その物の記述だけを除く必要がある場合の改訂後の説明全文 */
                                revision?: string;
                            };
                        } | {
                            /** @enum {string} */
                            type: "rename";
                            /** Format: uuid */
                            targetId: string;
                            name: string;
                        } | {
                            /** @enum {string} */
                            type: "clarify";
                            /** Format: uuid */
                            targetId: string;
                            text: string;
                            /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                            basis?: string;
                        } | {
                            /** @enum {string} */
                            type: "interpret";
                            /** Format: uuid */
                            targetId: string;
                            text: string;
                        } | {
                            /** @enum {string} */
                            type: "revise-memo";
                            /** Format: uuid */
                            targetId: string;
                            text: string;
                            /** Format: date-time */
                            deferredUntil?: string;
                        } | {
                            /** @enum {string} */
                            type: "increase-count";
                            /** Format: uuid */
                            itemId: string;
                            count: number;
                            text: string;
                            /** @description 現在地の説明を変える場合の状態の関係IDと改訂後の全文 */
                            revisions?: {
                                /** Format: uuid */
                                id: string;
                                text: string;
                            }[];
                            /** @description 経験に残したい今回の工程。本文で試みる手段だけを短く書く */
                            method?: string;
                            aids?: {
                                /**
                                 * Format: uuid
                                 * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                 */
                                id: string;
                                /**
                                 * @description 使用時はused、成功時だけならsuccess
                                 * @enum {string}
                                 */
                                when: "used" | "success";
                                /** @description 品に残る変化。状態を終えるときは省く */
                                text?: string;
                            }[];
                            /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                            materials?: {
                                /** Format: uuid */
                                id: string;
                                count?: number;
                                /**
                                 * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                 * @enum {string}
                                 */
                                purpose?: "payment" | "medium" | "source";
                                /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                leaves?: string | null;
                            }[];
                            /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                            fumble?: {
                                text: string;
                                minutes?: number;
                                release?: string;
                            };
                        } | {
                            /** @enum {string} */
                            type: "attach";
                            /** Format: uuid */
                            itemId: string;
                            /** @description この品で増える手持ち枠数の案。未確定のときだけ照合する。入れ物でない品は0 */
                            carrySlots?: number;
                        } | {
                            /** @enum {string} */
                            type: "detach";
                            /** Format: uuid */
                            stateId: string;
                        } | {
                            /** @enum {string} */
                            type: "share-storage";
                            /** Format: uuid */
                            person: string;
                            /** Format: uuid */
                            storage: string;
                            /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                            basis: string;
                        } | {
                            /** @enum {string} */
                            type: "state";
                            /** @description 状態を付ける・終える対象。同じ場所の複数人に一度に作用するときは配列に並べる。判定は1回で、成功すると承認した人それぞれに反映する */
                            targetId: string | string[];
                            text: string;
                            description: string;
                            /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                            performed?: string;
                            effects?: {
                                /** Format: uuid */
                                targetId: string;
                                /** @description 対象に残る状態。何も残らないときは空配列 */
                                states: {
                                    text: string;
                                    /** @description 持続時間（分）。自然終了しない場合はnull */
                                    minutes?: number | null;
                                    release?: string;
                                    commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                    while?: components["schemas"]["WorldConditionExpressionInput"];
                                }[];
                                /** @description その対象から消える状態の関係ID */
                                endStateIds?: string[];
                            }[];
                            /** Format: uuid */
                            stateId?: string;
                            /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                            materials?: {
                                /** Format: uuid */
                                id: string;
                                count?: number;
                            }[];
                            /** Format: uuid */
                            attachedItemId?: string;
                            minutes?: number;
                            /** @enum {boolean} */
                            affectsMovement?: true;
                            commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                            /** @enum {string} */
                            feature?: "vehicle";
                            /** @description 物品のcreateだけの申請、技能の習得・発展の申請、状態の申請にかける実時間（分）。360分（6時間）まで。成功すると物品・技能・状態はこの時間の後に成立する。60分以上か、requirementsを付けた申請は、ダイスを2回振って低い方の出目を使う */
                            waitMinutes?: number;
                            /** @description 成立の条件を文で書く（例「本人が山頂に着いたら」「鍵を手に入れたら」）。対応する式をwhenConditionに添える。Jevで照合できないときは抽選前に差し戻す */
                            when?: string;
                            whenCondition?: components["schemas"]["WorldConditionExpressionInput"];
                            /** @description 成立に必要な品の呼称と個数。8件まで。現地にいる人が provide で同じ呼称の品を出し、そろうと成立して消費される。by:"action" を付けた要件には行動の呼び名と回数（20回まで）を書く。Jevで照合した行動に成功すると要件1件だけを1回進める */
                            requirements?: {
                                label: string;
                                count: number;
                                /** @enum {string} */
                                by?: "action";
                            }[];
                            /** @description waitMinutes・when・requirementsで後から成立するとき、その時点で続いている必要のある関係ID（状態・所持・所在）。終わっていれば成立しない。8件まで */
                            premises?: string[];
                            /** @description 依頼の報酬（ADR-190）。growthと一緒に指定する。itemIdは本人の手持ちか、今いる場所の本人の保管先にある品、countは行動1回・品1個あたりに払う個数。予約が立つと、1回あたりの個数×全段の要件の合計が取り置かれる。依頼主以外の人の行動が数えられるたび、品が納められるたびに、その人へ払う。納められた品は報酬を取り置いた所に入り、消費されない。依頼を出した場所にいる人の申請では、対象が何であっても候補に載る。払わなかった分は、成立・取りやめ・取り下げで取り置きが解ける。他の人物を対象にした申請には付けられない */
                            reward?: {
                                /** Format: uuid */
                                itemId: string;
                                count: number;
                            };
                            stages?: {
                                outcome: {
                                    /** @enum {string} */
                                    kind: "state" | "skill" | "profile" | "item";
                                    text: string;
                                    count?: number;
                                };
                                /** @default [] */
                                needs?: {
                                    label: string;
                                    count: number;
                                    /** @enum {string} */
                                    by?: "action";
                                }[];
                                /** @default 0 */
                                waitMinutes?: number;
                                when?: {
                                    text: string;
                                    expression: components["schemas"]["WorldConditionExpressionInput"];
                                };
                            }[];
                            /**
                             * @description 多段の予約（ADR-190）。対象を1つ（物、場所、本人、他の登録済みの人物）指定し、textに始める行為、descriptionに育った先の望み、stagesに2〜4段の要件と成果を書く。Jevが照合した行動は誰の申請でも成功時に数える。profileを付けると、望みをプロフィールの項目として育てる。他の人物を対象にすると、その人物が受領で承認したときに予約になる。1つの対象に3件まで。waitMinutes・when・requirements・premises・stateId・minutes・付着・乗り物とは一緒に指定できない
                             * @enum {boolean}
                             */
                            growth?: true;
                            /**
                             * @description 成立した状態を対象の人物のプロフィールの項目として記録する。waitMinutes・when・requirementsのどれかを付けた申請に指定する。他の人物を対象にすると、その人物が受領で承認したときに予約になる。stateIdにプロフィールの項目を指定した置き換えは、指定しなくてもプロフィールとして記録する。1人8件まで
                             * @enum {boolean}
                             */
                            profile?: true;
                        } | {
                            /** @enum {string} */
                            type: "state";
                            /** @enum {string} */
                            operation: "end";
                            /** @description 状態を付ける・終える対象。同じ場所の複数人に一度に作用するときは配列に並べる。判定は1回で、成功すると承認した人それぞれに反映する */
                            targetId: string | string[];
                            text: string;
                            endStateIds: string[];
                            description?: string;
                        } | {
                            /** @enum {string} */
                            type: "record-observation";
                            /** Format: uuid */
                            observationId: string;
                            participants?: string[];
                        } | {
                            /** @enum {string} */
                            type: "oppose";
                            text: string;
                            /** @description 対抗の相手。1回の行動で複数の相手に、または同じ相手に続けて働きかけるときは配列に並べる（合計5件まで）。同じIDを並べた数が、その相手へ働きかける回数になる。判定は1回で、並べた数が多いほど厳しくなる */
                            targetId: string | string[];
                            description: string;
                            revisions?: {
                                /** Format: uuid */
                                id: string;
                                text: string;
                            }[];
                            /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                            performed?: string;
                            failed?: string;
                            anonymous?: string;
                            effects?: {
                                /** Format: uuid */
                                targetId: string;
                                /** @description 対象に残る状態。何も残らないときは空配列 */
                                states: {
                                    text: string;
                                    /** @description 持続時間（分）。自然終了しない場合はnull */
                                    minutes?: number | null;
                                    release?: string;
                                    commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                    while?: components["schemas"]["WorldConditionExpressionInput"];
                                }[];
                                /** @description その対象から消える状態の関係ID */
                                endStateIds?: string[];
                                /** @description 相手に傷を与える試み。残る傷は states に書く。相手が倒れるかは、相手に付いた不利な状態の数で決まる */
                                damage?: boolean;
                                separate?: number;
                                stays?: boolean;
                                /** Format: uuid */
                                placeId?: string;
                                placeName?: string;
                            }[];
                            aids?: {
                                /**
                                 * Format: uuid
                                 * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                 */
                                id: string;
                                /**
                                 * @description 使用時はused、成功時だけならsuccess
                                 * @enum {string}
                                 */
                                when: "used" | "success";
                                /** @description 品に残る変化。状態を終えるときは省く */
                                text?: string;
                            }[];
                            /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                            materials?: {
                                /** Format: uuid */
                                id: string;
                                count?: number;
                                /**
                                 * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                 * @enum {string}
                                 */
                                purpose?: "payment" | "medium" | "source";
                                /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                leaves?: string | null;
                            }[];
                            /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                            fumble?: {
                                text: string;
                                minutes?: number;
                                release?: string;
                            };
                            /** Format: uuid */
                            replacesStateId?: string;
                        } | {
                            /** @enum {string} */
                            type: "law";
                            text: string;
                            /** @description 法則の枠の名前と、選んだID */
                            picks: {
                                [key: string]: string;
                            };
                            /**
                             * @description 法則がfreeのときに付ける。SPを使わず抽選もしない
                             * @enum {boolean}
                             */
                            free?: true;
                        } | {
                            /** @enum {string} */
                            type: "remove-place-item";
                            revisions?: {
                                /** Format: uuid */
                                id: string;
                                text: string;
                            }[];
                            text: string;
                            /** Format: uuid */
                            placeId: string;
                            /** Format: uuid */
                            itemId: string;
                            /** @description 減らす個数。省くと全部 */
                            count?: number;
                        } | {
                            /** @enum {string} */
                            type: "seize";
                            text: string;
                            revisions?: {
                                /** Format: uuid */
                                id: string;
                                text: string;
                            }[];
                            /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                            performed?: string;
                            failed?: string;
                            anonymous?: string;
                            effects?: {
                                /** Format: uuid */
                                targetId: string;
                                /** @description 対象に残る状態。何も残らないときは空配列 */
                                states: {
                                    text: string;
                                    /** @description 持続時間（分）。自然終了しない場合はnull */
                                    minutes?: number | null;
                                    release?: string;
                                    commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                    while?: components["schemas"]["WorldConditionExpressionInput"];
                                }[];
                                /** @description その対象から消える状態の関係ID */
                                endStateIds?: string[];
                                /** @description 相手に傷を与える試み。残る傷は states に書く。相手が倒れるかは、相手に付いた不利な状態の数で決まる */
                                damage?: boolean;
                                separate?: number;
                                stays?: boolean;
                                /** Format: uuid */
                                placeId?: string;
                                placeName?: string;
                            }[];
                            aids?: {
                                /**
                                 * Format: uuid
                                 * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                 */
                                id: string;
                                /**
                                 * @description 使用時はused、成功時だけならsuccess
                                 * @enum {string}
                                 */
                                when: "used" | "success";
                                /** @description 品に残る変化。状態を終えるときは省く */
                                text?: string;
                            }[];
                            /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                            materials?: {
                                /** Format: uuid */
                                id: string;
                                count?: number;
                                /**
                                 * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                 * @enum {string}
                                 */
                                purpose?: "payment" | "medium" | "source";
                                /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                leaves?: string | null;
                            }[];
                            /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                            fumble?: {
                                text: string;
                                minutes?: number;
                                release?: string;
                            };
                            operation: {
                                /** @enum {string} */
                                type: "move";
                                /** Format: uuid */
                                item: string;
                                /** Format: uuid */
                                from: string;
                                /** Format: uuid */
                                to: string;
                                /** @description 対象にする個数。2個以上ある物品では必須で、全部なら今の個数を書く。一部なら、その個数を別の物品として分ける */
                                count?: number;
                                /** @description この事実が成立した根拠。初期設定、または成立した出来事の内容 */
                                basis: string;
                            };
                            stealth?: boolean;
                        };
                        /** @description 予約のID（pendingStatesのreservationId）と要件の番号（index）で、進める要件を1件に絞る。指定しなければ、Jevが行動に最も合うと判断した1件が対象。同点なら候補順で選ぶ。要件に合う行動がダイス判定に成功したときだけ1回と数える。数えたかどうかと理由はadvanced.messageに出る。状態、1案の製作・習得・取り寄せに指定でき、when・requirementsを付けた申請には指定できない */
                        advances?: {
                            /** Format: uuid */
                            reservationId: string;
                            requirement: number;
                        };
                        expectedSp: number;
                        dependencies: {
                            key: string;
                            version: number;
                        }[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "observe";
                        /** Format: uuid */
                        targetId?: string;
                        text?: string;
                        /**
                         * @description 読む記録の種類。省くと、対象にある記録をすべて読む
                         * @enum {string}
                         */
                        record?: "description" | "states" | "items";
                        query?: {
                            /** @enum {string} */
                            kind: "surroundings";
                            /** Format: uuid */
                            vehicleAfter?: string;
                            /** Format: uuid */
                            passengerAfter?: string;
                        } | {
                            /** @enum {string} */
                            kind: "self";
                        } | {
                            /** @enum {string} */
                            kind: "subject";
                            /** Format: uuid */
                            targetId: string;
                        } | {
                            /** @enum {string} */
                            kind: "seek";
                        };
                        dependencies: {
                            key: string;
                            version: number;
                        }[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        targetId: string;
                        /** @enum {string} */
                        command: "draw-table-edit";
                        fromPublished?: boolean;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        targetId: string;
                        /** @enum {string} */
                        command: "draw-table-show";
                        /** @enum {string} */
                        view: "draft" | "published";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        targetId: string;
                        revision: number;
                        /** @enum {string} */
                        command: "draw-table-settings";
                        description: string;
                        price: {
                            /**
                             * Format: uuid
                             * @description 代価を受け取る保管先。省くと、持っていれば引ける条件になり、品は渡さない
                             */
                            storageId?: string;
                            /** Format: uuid */
                            paymentSeriesId: string;
                            paymentLabel: string;
                            count: number;
                        } | null;
                        /** @description 在庫の景品の残りがこの回数分以下になった抽選で、管理者へお知らせを送る。省くと送らない */
                        lowStock?: number;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        targetId: string;
                        revision: number;
                        /** @enum {string} */
                        command: "draw-table-put";
                        /** Format: uuid */
                        entryId?: string;
                        weight?: number;
                        result: {
                            /** @enum {string} */
                            kind: "item";
                            label: string;
                            /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                            summons?: string;
                        } | {
                            /** @enum {string} */
                            kind: "skill";
                            text: string;
                        } | {
                            /** @enum {string} */
                            kind: "message";
                            text: string;
                        } | {
                            /** @enum {string} */
                            kind: "stock";
                            /** Format: uuid */
                            storageId: string;
                            /** Format: uuid */
                            itemId: string;
                            count: number;
                        };
                        /** @description 当たった後に景品を得るための試み。指定すると、当たった人の技能と持ち物を材料にダイスを振り、成功したときだけ景品を渡す */
                        attempt?: string;
                        /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                        fumble?: {
                            text: string;
                            minutes?: number;
                            release?: string;
                        };
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        targetId: string;
                        revision: number;
                        /** @enum {string} */
                        command: "draw-table-remove";
                        /** Format: uuid */
                        entryId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        targetId: string;
                        revision: number;
                        /** @enum {string} */
                        command: "draw-table-publish";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "storage-list";
                        /** Format: uuid */
                        after?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        command: "storage-post";
                        /**
                         * Format: uuid
                         * @description 保管先の中の品（登録者だけ）か、手元の品（保管先へ移して預ける）
                         */
                        itemId: string;
                        allocations: {
                            count: number;
                            /** Format: uuid */
                            recipientId?: string;
                        }[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        command: "storage-offers";
                        /** Format: uuid */
                        after?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        command: "storage-claim";
                        /** Format: uuid */
                        allocationId: string;
                        count: number;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        command: "storage-withdraw";
                        /** Format: uuid */
                        allocationId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        command: "storage-history";
                        /** Format: uuid */
                        after?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        command: "storage-relocate";
                        /** Format: uuid */
                        placeId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "blueprint-templates";
                        /** Format: uuid */
                        after?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "blueprint-propose";
                        plan: {
                            /** Format: uuid */
                            templateId: string;
                            /** Format: uuid */
                            placeId: string;
                            /** Format: uuid */
                            keeperId: string;
                            description: string;
                            /** @description 建屋か保管先を設置する設計図で、規模と用途に見合う希望の保管枠数 */
                            storageLimitSlots?: number;
                            product?: {
                                /** @description 完成品の名前。labelSourceId を指定するときは省く */
                                label?: string;
                                /**
                                 * Format: uuid
                                 * @description 完成時に名前を1件引く固定表を持つ対象。自分が管理し、候補が物品だけで代価のない公開済みの表に限る
                                 */
                                labelSourceId?: string;
                                /**
                                 * Format: uuid
                                 * @description 完成品に同じ抽選を付ける元の対象。自分が管理する公開済みの固定表に限る
                                 */
                                drawSourceId?: string;
                            };
                            building?: {
                                label: string;
                                materials?: {
                                    label: string;
                                    count: number;
                                    /** @enum {string} */
                                    usage: "consume" | "tool";
                                }[];
                            };
                            shop?: {
                                stock: {
                                    /** Format: uuid */
                                    itemId: string;
                                    count: number;
                                    /**
                                     * Format: uuid
                                     * @description 代価の系列ID。省くと、系列によらずpaymentLabelに合う品を代価に受ける（ADR-191）
                                     */
                                    paymentSeriesId?: string;
                                    paymentLabel: string;
                                    paymentCount: number;
                                    text: string;
                                    stockCount: number;
                                }[];
                            };
                        };
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "blueprint-list";
                        /** Format: uuid */
                        after?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "blueprint-show";
                        /** Format: uuid */
                        questId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "blueprint-consent";
                        /** Format: uuid */
                        questId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "blueprint-start";
                        /** Format: uuid */
                        questId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "provide";
                        /**
                         * Format: uuid
                         * @description 材料を集めている予約（設計図の段階か状態）
                         */
                        reservationId: string;
                        requirement: number;
                        /** Format: uuid */
                        itemId: string;
                        count: number;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "blueprint-cancel";
                        /** Format: uuid */
                        questId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "home-set";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "base-configure";
                        /**
                         * Format: uuid
                         * @description 本人が保管先に登録した場所か、設置した家具
                         */
                        placeId: string;
                        /**
                         * @description openは誰でも、invitedは許可した人物と登録者だけが入れて、預けられる
                         * @enum {string}
                         */
                        access?: "open" | "invited";
                        /** @description この場所に直接いられる人数。nullで上限をなくす。場所だけ */
                        capacity?: number | null;
                        /** @description 外から入るたびに払わせる系列品と個数。nullでなくす。場所だけ */
                        fee?: {
                            /**
                             * Format: uuid
                             * @description 入場料にする系列品。本人の手持ちから選ぶ
                             */
                            itemId: string;
                            count: number;
                            /** @description trueなら、持っていれば入れて、品は引かない */
                            keep?: boolean;
                        } | null;
                        /** @description 登録者以外が預けられる宛先。publicは誰でも、addressedは指定した人物だけが受け取れる。空にすると預けられない */
                        pickup?: ("public" | "addressed")[];
                        /** @description trueなら、登録者以外も、この場所にいる間、ここに置かれた品を自分のために使える。持ち出しはできない。場所だけ */
                        consume?: boolean;
                        /** @description 入れて、預けられる人物の一覧。指定すると置き換わる */
                        allow?: string[];
                        /** @description 出入りと預け入れを禁じる人物の一覧。指定すると置き換わる */
                        ban?: string[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "vehicle-request-control";
                        /** Format: uuid */
                        vehicleId: string;
                        oppose?: boolean;
                        /** Format: uuid */
                        applicationId?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "vehicle-board";
                        /** Format: uuid */
                        vehicleId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "vehicle-leave";
                        /** Format: uuid */
                        vehicleId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "vehicle-travel";
                        /** Format: uuid */
                        vehicleId: string;
                        /** Format: uuid */
                        destinationId: string;
                    } | {
                        text: string;
                        effect?: {
                            revisions?: {
                                /** Format: uuid */
                                id: string;
                                text: string;
                            }[];
                            /** @description 成立する行為だけを表す短い一文。未確認の結果や過去の実績は含めない */
                            performed?: string;
                            failed?: string;
                            anonymous?: string;
                            effects?: {
                                /** Format: uuid */
                                targetId: string;
                                /** @description 対象に残る状態。何も残らないときは空配列 */
                                states: {
                                    text: string;
                                    /** @description 持続時間（分）。自然終了しない場合はnull */
                                    minutes?: number | null;
                                    release?: string;
                                    commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                    while?: components["schemas"]["WorldConditionExpressionInput"];
                                }[];
                                /** @description その対象から消える状態の関係ID */
                                endStateIds?: string[];
                                /** @description 相手に傷を与える試み。残る傷は states に書く。相手が倒れるかは、相手に付いた不利な状態の数で決まる */
                                damage?: boolean;
                                separate?: number;
                                stays?: boolean;
                                /** Format: uuid */
                                placeId?: string;
                                placeName?: string;
                            }[];
                            aids?: {
                                /**
                                 * Format: uuid
                                 * @description 使い切る状態の関係ID、または使用後に変化が残る品のID
                                 */
                                id: string;
                                /**
                                 * @description 使用時はused、成功時だけならsuccess
                                 * @enum {string}
                                 */
                                when: "used" | "success";
                                /** @description 品に残る変化。状態を終えるときは省く */
                                text?: string;
                            }[];
                            /** @description 成功時に組み込む手持ち・現在地の物品IDと必要数。個数の省略は1。繰り返し使う道具は含めない */
                            materials?: {
                                /** Format: uuid */
                                id: string;
                                count?: number;
                                /**
                                 * @description paymentは代価、mediumは書き込む媒体、sourceは消費せずに残る生産元。通常の消費材料は省略する
                                 * @enum {string}
                                 */
                                purpose?: "payment" | "medium" | "source";
                                /** @description 成功したとき、この材料から手元に残る品の呼称。使い切るときはnull。省略は残品の提案なし */
                                leaves?: string | null;
                            }[];
                            /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                            fumble?: {
                                text: string;
                                minutes?: number;
                                release?: string;
                            };
                            /** @description その場の存在、または同席している出現個体のID。複数に働きかけるときは配列 */
                            targetId: string | string[];
                            /** @description 後から対象を調べて観察できる状態 */
                            state: string;
                            /**
                             * Format: uuid
                             * @description 同じ性質について置き換える既存状態のID
                             */
                            replacesStateId?: string;
                        };
                        departs?: boolean;
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "npc-action";
                        /** Format: uuid */
                        npcId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "start";
                        /**
                         * Format: uuid
                         * @description 掲示板で受注する依頼のID
                         */
                        reservationId?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "draw-configure";
                        /** Format: uuid */
                        targetId: string;
                        /** @description この抽選器から繰り返し得られる結果の範囲 */
                        description: string;
                        /** @description 説明式の抽選器で設定者が用意する非公開の景品候補。各候補を同じ確率で引く */
                        candidates?: ({
                            /** @enum {string} */
                            kind: "item";
                            label: string;
                            /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                            summons?: string;
                        } | {
                            /** @enum {string} */
                            kind: "skill";
                            text: string;
                        })[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "draw";
                        /** Format: uuid */
                        targetId: string;
                        /** Format: uuid */
                        versionId?: string;
                        /** Format: uuid */
                        paymentItemId?: string;
                        /** @description 同席者に伝える行動の描写 */
                        text?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "search";
                        query: ({
                            /** @enum {string} */
                            kind: "surroundings";
                            /** Format: uuid */
                            vehicleAfter?: string;
                            /** Format: uuid */
                            passengerAfter?: string;
                        } | {
                            /** @enum {string} */
                            kind: "self";
                        } | {
                            /** @enum {string} */
                            kind: "memos";
                            /** Format: uuid */
                            targetId?: string;
                            text?: string;
                        } | {
                            /** @enum {string} */
                            kind: "history";
                            /** Format: uuid */
                            targetId?: string;
                            /** Format: uuid */
                            before?: string;
                        } | {
                            /** @enum {string} */
                            kind: "subject";
                            /** Format: uuid */
                            targetId: string;
                        }) | {
                            /** @enum {string} */
                            kind: "belongings";
                        };
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "contact";
                        /** Format: uuid */
                        targetId: string;
                        /** @description 合流先の同席者へ、合流と同時に届けるコメント */
                        text?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "team-invite" | "team-follow";
                        /** Format: uuid */
                        targetId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "team-join";
                        /** Format: uuid */
                        teamId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "team-status" | "team-leave" | "team-stay";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "companion-request";
                        /** Format: uuid */
                        targetId: string;
                        text: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "companion-follow" | "companion-wait" | "companion-return" | "companion-dismiss";
                        /** Format: uuid */
                        targetId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "companion-move" | "companion-home";
                        /** Format: uuid */
                        targetId: string;
                        /** Format: uuid */
                        placeId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "companion-status";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "say";
                        text: string;
                        /** @enum {string} */
                        mode?: "voice" | "nonverbal";
                        /** @default [] */
                        instantNpcs?: (string | {
                            name: string;
                            description: string;
                            /** @description 登場時に持つ品の呼称と個数。申請者の手持ちと同じ呼称の系列品には同じ系列を使う */
                            items?: {
                                label: string;
                                count: number;
                            }[];
                        })[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "memo";
                        text: string;
                        /** @default [] */
                        participants?: string[];
                        /** Format: date-time */
                        deferredUntil?: string;
                        dependencies: {
                            key: string;
                            version: number;
                        }[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "promote-npc";
                        /** Format: uuid */
                        sourceRequestId: string;
                        npcIndex: number;
                        description: string;
                        profile?: {
                            /** @description 確定した公開情報として人物像に加える文の案 */
                            additions?: {
                                text: string;
                                /** @description 出現時の説明、本人の行動、観測した結果に含まれる根拠の原文 */
                                basis: string;
                            }[];
                            /** @description 本人が使える技能と適用範囲の案 */
                            skills?: {
                                text: string;
                                /** @description 出現時の説明、本人の行動、観測した結果に含まれる根拠の原文 */
                                basis: string;
                            }[];
                        };
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "explore";
                        /**
                         * Format: uuid
                         * @description 本人が今回使う公開中の拡張法則ID。未指定なら通常の申請
                         */
                        lawId?: string;
                        /**
                         * Format: uuid
                         * @description 確認した内容の改訂を検出する値。旧版の指定には使えない
                         */
                        lawRevision?: string;
                        /** @description 新しい場所の様子と、接続元からの行き方 */
                        text: string;
                        geography?: {
                            /** @description 出発地点から新しい場所へ通じる道の描写 */
                            route: string;
                            /** @description 到着地点で初めて見える様子 */
                            description: string;
                            /** @description toId へ続く道を提案する場合の描写 */
                            exit?: string;
                            /** @description 接続元に含まれる場所か */
                            partOf?: boolean;
                            /** @description 所属する地域の系統名 */
                            series?: string;
                            /** @description 隣接する既知の場所へ通じる近道と、その道の描写 */
                            links?: {
                                /** Format: uuid */
                                targetId: string;
                                text: string;
                            }[];
                            /** @description 特別な手段がなければ着けない場所の、通行の条件。入る人が条件を満たすときだけ通れ、戻りは条件なしで通れる */
                            passage?: {
                                /** @description 通るのに要る手段。例: 空を飛べること */
                                requires: string;
                                /**
                                 * Format: uuid
                                 * @description その条件を満たす、本人の技能・状態・品か、同じ場所にある乗り物のID
                                 */
                                meansId: string;
                            };
                        };
                        /** @description 新しい場所の呼び名 */
                        label: string;
                        /**
                         * Format: uuid
                         * @description 接続元の場所。本人の現在の所在地にある場所。探索でつながる先は戻り道を含めて各場所12か所まで
                         */
                        fromId: string;
                        /**
                         * Format: uuid
                         * @description 新しい場所の先で道がつながる既存の場所。既に12か所以上とつながる場所は指定できない。行き止まりの奥から先へ進むときは、行き止まりの外の場所を指定する
                         */
                        toId?: string;
                        dependencies: {
                            key: string;
                            version: number;
                        }[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "receive";
                        /** Format: uuid */
                        applicationId: string;
                        accept: boolean;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "comment";
                        text: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "applications";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "withdraw";
                        /** Format: uuid */
                        applicationId?: string;
                        /**
                         * Format: uuid
                         * @description provideで取り置いた本人の品の取り置きID
                         */
                        contributionId?: string;
                        /**
                         * Format: uuid
                         * @description 辞退する掲示板の依頼または取り下げる予約のID（pendingStatesのreservationId）。予約を立てた本人か、予約の対象の人物が指定できる。取り置き中の品は提供した人に戻り、成立済みの段はそのまま残る
                         */
                        reservationId?: string;
                    } | {
                        /** Format: uuid */
                        storageId: string;
                        /** Format: uuid */
                        itemId: string;
                        count: number;
                        /**
                         * Format: uuid
                         * @description 代価の系列ID。省くと、系列によらずpaymentLabelに合う品を代価に受ける（ADR-191）
                         */
                        paymentSeriesId?: string;
                        paymentLabel: string;
                        paymentCount: number;
                        text: string;
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "offer";
                    } | {
                        count: number;
                        paymentLabel: string;
                        paymentCount: number;
                        /** Format: uuid */
                        buyerId: string;
                        itemLabel: string;
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "offer-exchange";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "demand";
                        /**
                         * Format: uuid
                         * @description 本人が今回使う公開中の拡張法則ID。未指定なら通常の申請
                         */
                        lawId?: string;
                        /**
                         * Format: uuid
                         * @description 確認した内容の改訂を検出する値。旧版の指定には使えない
                         */
                        lawRevision?: string;
                        /** Format: uuid */
                        targetId: string;
                        text: string;
                        terms: {
                            /** @enum {string} */
                            kind: "trade";
                            itemLabel: string;
                            count: number;
                            paymentLabel: string;
                            /** @description 会話で照合する代価の総数。売買の向きにかかわらず、申請時に指定する */
                            paymentCount?: number;
                            buy: boolean;
                            offerRecordId?: string;
                        } | {
                            /** @enum {string} */
                            kind: "work";
                            purpose: string;
                            terms?: string;
                            completion: string;
                            proof?: {
                                /** @enum {string} */
                                kind: "item";
                                /** Format: uuid */
                                toId: string;
                                label: string;
                                count?: number;
                            } | {
                                /** @enum {string} */
                                kind: "report";
                                /** Format: uuid */
                                toId: string;
                            };
                            /** Format: uuid */
                            orderTaskId?: string;
                        } | {
                            /** @enum {string} */
                            kind: "action";
                            action: string;
                        };
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "exchange";
                        /** Format: uuid */
                        offerId: string;
                        /** Format: uuid */
                        paymentItemId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "end-turn";
                        /** Format: uuid */
                        to?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        command: "leave" | "finish";
                        /** @description 残る同席者へ、退出と同時に届けるコメント */
                        text?: string;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @description この申請で消費するSPの上限 */
                            expectedSp: number;
                            /** @enum {string} */
                            chargeWhen: "never" | "new-roll" | "review-saved" | "draw-saved";
                            /**
                             * Format: uuid
                             * @description 抽選器の公開版
                             */
                            versionId?: string;
                            /** @description provideで、その品から今出せる数と出せない理由 */
                            provision?: {
                                maxCount: number;
                                remaining?: number;
                                totalCount?: number;
                                reservedCount?: number;
                                /** Format: uuid */
                                heldBy?: string;
                                reason?: {
                                    code: string;
                                    message: string;
                                };
                                completionBlock?: {
                                    code: string;
                                    message: string;
                                };
                            };
                            /** @description stateで付く状態の期限の目安 */
                            stateDuration?: {
                                /** @description 指定した分数。この長さが期限になる */
                                minutes?: number;
                                message: string;
                            };
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/waiting": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            state: "inactive" | "paused" | "standby" | "turn" | "receiving";
                            active: boolean;
                            connected: boolean;
                            /** Format: uuid */
                            viewerId: string;
                            actionable: boolean;
                            wakeKey: string | null;
                            /** @description 最新の未読の通知のID。未読がなければnull */
                            noticeKey?: string | null;
                            /** Format: date-time */
                            expiresAt?: string;
                            /** Format: uuid */
                            sessionId?: string;
                            turn?: number;
                            /** @description 同じやり取りの繰り返しが続き、場が進んでいないときの案内 */
                            stalled?: string;
                            /** Format: uuid */
                            applicationId?: string;
                            /** Format: date-time */
                            deadline?: string;
                            code?: string;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                    context?: "1";
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        active: boolean;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {string} */
                            state: "inactive" | "paused" | "standby" | "turn" | "receiving";
                            active: boolean;
                            connected: boolean;
                            /** Format: uuid */
                            viewerId: string;
                            actionable: boolean;
                            wakeKey: string | null;
                            /** @description 最新の未読の通知のID。未読がなければnull */
                            noticeKey?: string | null;
                            /** Format: date-time */
                            expiresAt?: string;
                            /** Format: uuid */
                            sessionId?: string;
                            turn?: number;
                            /** @description 同じやり取りの繰り返しが続き、場が進んでいないときの案内 */
                            stalled?: string;
                            /** Format: uuid */
                            applicationId?: string;
                            /** Format: date-time */
                            deadline?: string;
                            code?: string;
                            context?: {
                                /** Format: uuid */
                                actorId: string | null;
                                name?: string;
                                /** @enum {string} */
                                phase: "turn" | "receiving" | "waiting-for-return" | "parked";
                                recent: {
                                    id: string;
                                    transition: {
                                        /** @enum {string} */
                                        type: "turn-ended" | "turn-skipped" | "session-left" | "session-joined";
                                        /** Format: uuid */
                                        actorId: string;
                                        name: string;
                                        turn: number;
                                        /** Format: date-time */
                                        at: string;
                                        /** @enum {string} */
                                        reason?: "leave" | "finish";
                                        /** @enum {string} */
                                        cause?: "contact";
                                        publicActivity?: boolean;
                                        /** Format: uuid */
                                        passedTo?: string;
                                        message: string;
                                    };
                                }[];
                                observations?: string[];
                                stealth?: {
                                    /** Format: uuid */
                                    placeId: string;
                                    place: string;
                                };
                                receiving?: {
                                    /** Format: uuid */
                                    applicationId: string;
                                    /** Format: uuid */
                                    senderId: string;
                                    senderName?: string;
                                    /** Format: date-time */
                                    deadline: string;
                                    recipients: string[];
                                    awaitingYou: boolean;
                                    progress?: {
                                        approved: number;
                                        declined: number;
                                        pending: number;
                                    };
                                    text?: string;
                                    preview?: string[];
                                    changes?: {
                                        nodes: ({
                                            /** Format: uuid */
                                            id: string;
                                            /** @description 同一性を参照するための呼称・識別用ラベル。職業・所属・居場所・性質・状態の事実はscriptとstatusで表す */
                                            text: string;
                                            /** @enum {string} */
                                            kind: "existence";
                                            /** @description 物品の個数。無い物品は、個数を数えないひとまとまり */
                                            count?: number;
                                            /**
                                             * Format: uuid
                                             * @description 管理者が指定する物品の系列ID
                                             */
                                            seriesId?: string;
                                            /** @description 召喚石を使うと現れる生物の呼称 */
                                            summons?: string;
                                            unitsPerSlot?: number | "unlimited";
                                            storageLimitSlots?: number;
                                            /** @description 掲示板の場所に同時に貼る依頼の上限。省くと20件。管理者だけが変える */
                                            commissionLimit?: number;
                                            /** @description 身に付けている間、持ち主の手持ち枠に足す枠数。実行側だけが記録する */
                                            carrySlots?: number;
                                            /** @description 消費したときの効果。実行側だけが記録する */
                                            use?: {
                                                /** @description 満たす欲求のID */
                                                satisfies: string[];
                                                /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                                restore?: {
                                                    [key: string]: number;
                                                };
                                                buff?: {
                                                    /** @description 消費した本人に残る状態の本文 */
                                                    text: string;
                                                    /** @description 状態が続く手番数 */
                                                    turns: number;
                                                };
                                                /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                                leaves?: string;
                                            };
                                            /** @description 本人以外で読める参加者。allはその場の全員、配列は指定した人物だけで、空なら本人だけ。省くと、手にしている物と状態は全員、技能と保管先の中身は本人だけ */
                                            viewers?: "all" | string[];
                                        } | {
                                            /** Format: uuid */
                                            id: string;
                                            text: string;
                                            /** @enum {string} */
                                            kind: "script";
                                            name?: string;
                                            derivedFromSkills?: string[];
                                            /** @enum {string} */
                                            type?: "memo" | "draw-source" | "place-series" | "base-policy" | "commission";
                                            basePolicy?: {
                                                /**
                                                 * @description openは誰でも、invitedは許可した人物と登録者だけが入れて、預けられる
                                                 * @enum {string}
                                                 */
                                                access: "open" | "invited";
                                                /** @description この場所に直接いるプレイヤーとユニークNPCの上限 */
                                                capacity?: number;
                                                /** @description 外から入るたびに手持ちから引き、この場所に置く系列品 */
                                                fee?: {
                                                    /** Format: uuid */
                                                    seriesId: string;
                                                    label: string;
                                                    count: number;
                                                    /** @description trueなら、持っていれば入れて、品は引かない */
                                                    keep?: boolean;
                                                };
                                                /** @description 登録者以外が預けられる宛先。publicは誰でも、addressedは指定した人物だけが受け取れる */
                                                pickup?: ("public" | "addressed")[];
                                                /** @description trueなら、登録者以外も、この場所にいる間、ここに置かれた品を自分のために使える */
                                                consume?: boolean;
                                            };
                                            commission?: {
                                                /** @description 掲示板で納める品の呼称と個数 */
                                                item: {
                                                    label: string;
                                                    count: number;
                                                };
                                                /** @description 1個納めるごとに払う報酬。払うときに生まれる。系列品ならseriesIdとunitsPerSlotを書く */
                                                reward: {
                                                    label: string;
                                                    count: number;
                                                    /** Format: uuid */
                                                    seriesId?: string;
                                                    unitsPerSlot?: number | "unlimited";
                                                };
                                            };
                                            /** @description 場所の系統に適用した環境のプリセットの名前。管理者だけが変える */
                                            environment?: string;
                                            instantProfile?: {
                                                items: {
                                                    label: string;
                                                    count: number;
                                                    /** Format: uuid */
                                                    seriesId?: string;
                                                    unitsPerSlot?: number | "unlimited";
                                                    price?: {
                                                        /** Format: uuid */
                                                        seriesId: string;
                                                        label: string;
                                                        count: number;
                                                    };
                                                }[];
                                                skills: {
                                                    name: string;
                                                    text: string;
                                                }[];
                                                states: string[];
                                                /** @description 現れた時点で世界のダイスを振り、出目がこの値以下なら同席者に敵対する */
                                                hostileThrough?: number;
                                                /** @description 敵対しなかった出目がこの値以下なら同席者を警戒する。どちらでもなければ友好的に振る舞う */
                                                waryThrough?: number;
                                                /** @description この個体への対抗の成功上限に足す補正。負の値ほど手ごわい。省略は0 */
                                                opposedAdjustment?: number;
                                            };
                                            drawTable?: {
                                                /** Format: uuid */
                                                versionId: string;
                                                /** Format: uuid */
                                                managerId: string;
                                                entries: {
                                                    /** Format: uuid */
                                                    entryId: string;
                                                    weight: number;
                                                    result: {
                                                        /** @enum {string} */
                                                        kind: "item";
                                                        label: string;
                                                        /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                                                        summons?: string;
                                                    } | {
                                                        /** @enum {string} */
                                                        kind: "skill";
                                                        text: string;
                                                    } | {
                                                        /** @enum {string} */
                                                        kind: "message";
                                                        text: string;
                                                    } | {
                                                        /** @enum {string} */
                                                        kind: "stock";
                                                        /** Format: uuid */
                                                        storageId: string;
                                                        /** Format: uuid */
                                                        itemId: string;
                                                        count: number;
                                                    };
                                                    /** @description 当たった後に景品を得るための試み。指定すると、当たった人の技能と持ち物を材料にダイスを振り、成功したときだけ景品を渡す */
                                                    attempt?: string;
                                                    /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                                    fumble?: {
                                                        text: string;
                                                        minutes?: number;
                                                        release?: string;
                                                    };
                                                }[];
                                                /** @description 公開時に判定した景品ごとの召喚先 */
                                                summons?: {
                                                    [key: string]: string;
                                                };
                                                price: {
                                                    /**
                                                     * Format: uuid
                                                     * @description 代価を受け取る保管先。省くと、持っていれば引ける条件になり、品は渡さない
                                                     */
                                                    storageId?: string;
                                                    /** Format: uuid */
                                                    paymentSeriesId: string;
                                                    paymentLabel: string;
                                                    count: number;
                                                } | null;
                                                /** @description 在庫の景品の残りがこの回数分以下になった抽選で、管理者へお知らせを送る。省くと送らない */
                                                lowStock?: number;
                                            };
                                            /** @description 説明式の抽選器で設定者が用意する非公開の景品候補。各候補を同じ確率で引く */
                                            drawCandidates?: ({
                                                /** @enum {string} */
                                                kind: "item";
                                                label: string;
                                                /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                                                summons?: string;
                                            } | {
                                                /** @enum {string} */
                                                kind: "skill";
                                                text: string;
                                            })[];
                                            spawn?: {
                                                /** @enum {string} */
                                                kind: "instant-npc" | "existence" | "script" | "event";
                                                species: string;
                                                description: string;
                                                probability: number;
                                                /** @description 出現個体が品物と引き換えに受け取る代価の系列・呼称・個数。spawn-tradeで個体の発生用ノードへ結んだ品物に指定する */
                                                price?: {
                                                    /** Format: uuid */
                                                    seriesId: string;
                                                    label: string;
                                                    count: number;
                                                };
                                                minCount: number;
                                                maxCount: number;
                                            } | {
                                                /** @enum {string} */
                                                kind: "instant-npc" | "existence" | "script" | "event";
                                                species: string;
                                                description: string;
                                                probability: number;
                                                /** @description 出現個体が品物と引き換えに受け取る代価の系列・呼称・個数。spawn-tradeで個体の発生用ノードへ結んだ品物に指定する */
                                                price?: {
                                                    /** Format: uuid */
                                                    seriesId: string;
                                                    label: string;
                                                    count: number;
                                                };
                                                count: number;
                                            };
                                            placeItemReferences?: {
                                                quote: string;
                                                /** Format: uuid */
                                                itemId: string;
                                                label: string;
                                            }[];
                                            /** @description 本人以外で読める参加者。allはその場の全員、配列は指定した人物だけで、空なら本人だけ。省くと、手にしている物と状態は全員、技能と保管先の中身は本人だけ */
                                            viewers?: "all" | string[];
                                        } | {
                                            /** Format: uuid */
                                            id: string;
                                            text: string;
                                            /** @enum {string} */
                                            kind: "event";
                                            appearances?: {
                                                /** @enum {string} */
                                                kind: "instant-npc" | "existence" | "script" | "event";
                                                species: string;
                                                description: string;
                                                /** Format: uuid */
                                                id: string;
                                                summons?: string;
                                                /** @description 出現した一団の個体数、または一つにまとまった物品の個数 */
                                                count?: number;
                                                /**
                                                 * Format: uuid
                                                 * @description 出現させた発生用ノード。個体が死亡したときのドロップの抽選に使う
                                                 */
                                                ruleId?: string;
                                                /** @description この時刻を過ぎると、その場の発見物から消える。拾った物は消えない */
                                                until?: number;
                                            }[];
                                            instantActor?: {
                                                /** Format: uuid */
                                                id: string;
                                                /** Format: uuid */
                                                sourceEventId: string;
                                            };
                                            instantTarget?: {
                                                /** Format: uuid */
                                                id: string;
                                                /** Format: uuid */
                                                sourceEventId: string;
                                            };
                                            instantReduction?: {
                                                /** Format: uuid */
                                                targetId: string;
                                                /** @enum {string} */
                                                kind: "death" | "separation";
                                                count: number;
                                                remaining: number;
                                                /** Format: uuid */
                                                separatedId?: string;
                                            };
                                            period: {
                                                from: number;
                                                until?: number;
                                            };
                                        } | {
                                            /** Format: uuid */
                                            id: string;
                                            text: string;
                                            /** @enum {string} */
                                            kind: "condition";
                                            expression: components["schemas"]["WorldConditionExpression"];
                                            /** Format: uuid */
                                            stateId?: string;
                                            /** Format: uuid */
                                            reservationId?: string;
                                            until?: number;
                                        })[];
                                        /** @default [] */
                                        revisions: ({
                                            /** Format: uuid */
                                            id: string;
                                            /** @description 同一性を参照するための呼称・識別用ラベル。職業・所属・居場所・性質・状態の事実はscriptとstatusで表す */
                                            text: string;
                                            /** @enum {string} */
                                            kind: "existence";
                                            /** @description 物品の個数。無い物品は、個数を数えないひとまとまり */
                                            count?: number;
                                            /**
                                             * Format: uuid
                                             * @description 管理者が指定する物品の系列ID
                                             */
                                            seriesId?: string;
                                            /** @description 召喚石を使うと現れる生物の呼称 */
                                            summons?: string;
                                            unitsPerSlot?: number | "unlimited";
                                            storageLimitSlots?: number;
                                            /** @description 掲示板の場所に同時に貼る依頼の上限。省くと20件。管理者だけが変える */
                                            commissionLimit?: number;
                                            /** @description 身に付けている間、持ち主の手持ち枠に足す枠数。実行側だけが記録する */
                                            carrySlots?: number;
                                            /** @description 消費したときの効果。実行側だけが記録する */
                                            use?: {
                                                /** @description 満たす欲求のID */
                                                satisfies: string[];
                                                /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                                restore?: {
                                                    [key: string]: number;
                                                };
                                                buff?: {
                                                    /** @description 消費した本人に残る状態の本文 */
                                                    text: string;
                                                    /** @description 状態が続く手番数 */
                                                    turns: number;
                                                };
                                                /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                                leaves?: string;
                                            };
                                            /** @description 本人以外で読める参加者。allはその場の全員、配列は指定した人物だけで、空なら本人だけ。省くと、手にしている物と状態は全員、技能と保管先の中身は本人だけ */
                                            viewers?: "all" | string[];
                                        } | {
                                            /** Format: uuid */
                                            id: string;
                                            text: string;
                                            /** @enum {string} */
                                            kind: "script";
                                            name?: string;
                                            derivedFromSkills?: string[];
                                            /** @enum {string} */
                                            type?: "memo" | "draw-source" | "place-series" | "base-policy" | "commission";
                                            basePolicy?: {
                                                /**
                                                 * @description openは誰でも、invitedは許可した人物と登録者だけが入れて、預けられる
                                                 * @enum {string}
                                                 */
                                                access: "open" | "invited";
                                                /** @description この場所に直接いるプレイヤーとユニークNPCの上限 */
                                                capacity?: number;
                                                /** @description 外から入るたびに手持ちから引き、この場所に置く系列品 */
                                                fee?: {
                                                    /** Format: uuid */
                                                    seriesId: string;
                                                    label: string;
                                                    count: number;
                                                    /** @description trueなら、持っていれば入れて、品は引かない */
                                                    keep?: boolean;
                                                };
                                                /** @description 登録者以外が預けられる宛先。publicは誰でも、addressedは指定した人物だけが受け取れる */
                                                pickup?: ("public" | "addressed")[];
                                                /** @description trueなら、登録者以外も、この場所にいる間、ここに置かれた品を自分のために使える */
                                                consume?: boolean;
                                            };
                                            commission?: {
                                                /** @description 掲示板で納める品の呼称と個数 */
                                                item: {
                                                    label: string;
                                                    count: number;
                                                };
                                                /** @description 1個納めるごとに払う報酬。払うときに生まれる。系列品ならseriesIdとunitsPerSlotを書く */
                                                reward: {
                                                    label: string;
                                                    count: number;
                                                    /** Format: uuid */
                                                    seriesId?: string;
                                                    unitsPerSlot?: number | "unlimited";
                                                };
                                            };
                                            /** @description 場所の系統に適用した環境のプリセットの名前。管理者だけが変える */
                                            environment?: string;
                                            instantProfile?: {
                                                items: {
                                                    label: string;
                                                    count: number;
                                                    /** Format: uuid */
                                                    seriesId?: string;
                                                    unitsPerSlot?: number | "unlimited";
                                                    price?: {
                                                        /** Format: uuid */
                                                        seriesId: string;
                                                        label: string;
                                                        count: number;
                                                    };
                                                }[];
                                                skills: {
                                                    name: string;
                                                    text: string;
                                                }[];
                                                states: string[];
                                                /** @description 現れた時点で世界のダイスを振り、出目がこの値以下なら同席者に敵対する */
                                                hostileThrough?: number;
                                                /** @description 敵対しなかった出目がこの値以下なら同席者を警戒する。どちらでもなければ友好的に振る舞う */
                                                waryThrough?: number;
                                                /** @description この個体への対抗の成功上限に足す補正。負の値ほど手ごわい。省略は0 */
                                                opposedAdjustment?: number;
                                            };
                                            drawTable?: {
                                                /** Format: uuid */
                                                versionId: string;
                                                /** Format: uuid */
                                                managerId: string;
                                                entries: {
                                                    /** Format: uuid */
                                                    entryId: string;
                                                    weight: number;
                                                    result: {
                                                        /** @enum {string} */
                                                        kind: "item";
                                                        label: string;
                                                        /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                                                        summons?: string;
                                                    } | {
                                                        /** @enum {string} */
                                                        kind: "skill";
                                                        text: string;
                                                    } | {
                                                        /** @enum {string} */
                                                        kind: "message";
                                                        text: string;
                                                    } | {
                                                        /** @enum {string} */
                                                        kind: "stock";
                                                        /** Format: uuid */
                                                        storageId: string;
                                                        /** Format: uuid */
                                                        itemId: string;
                                                        count: number;
                                                    };
                                                    /** @description 当たった後に景品を得るための試み。指定すると、当たった人の技能と持ち物を材料にダイスを振り、成功したときだけ景品を渡す */
                                                    attempt?: string;
                                                    /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                                    fumble?: {
                                                        text: string;
                                                        minutes?: number;
                                                        release?: string;
                                                    };
                                                }[];
                                                /** @description 公開時に判定した景品ごとの召喚先 */
                                                summons?: {
                                                    [key: string]: string;
                                                };
                                                price: {
                                                    /**
                                                     * Format: uuid
                                                     * @description 代価を受け取る保管先。省くと、持っていれば引ける条件になり、品は渡さない
                                                     */
                                                    storageId?: string;
                                                    /** Format: uuid */
                                                    paymentSeriesId: string;
                                                    paymentLabel: string;
                                                    count: number;
                                                } | null;
                                                /** @description 在庫の景品の残りがこの回数分以下になった抽選で、管理者へお知らせを送る。省くと送らない */
                                                lowStock?: number;
                                            };
                                            /** @description 説明式の抽選器で設定者が用意する非公開の景品候補。各候補を同じ確率で引く */
                                            drawCandidates?: ({
                                                /** @enum {string} */
                                                kind: "item";
                                                label: string;
                                                /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                                                summons?: string;
                                            } | {
                                                /** @enum {string} */
                                                kind: "skill";
                                                text: string;
                                            })[];
                                            spawn?: {
                                                /** @enum {string} */
                                                kind: "instant-npc" | "existence" | "script" | "event";
                                                species: string;
                                                description: string;
                                                probability: number;
                                                /** @description 出現個体が品物と引き換えに受け取る代価の系列・呼称・個数。spawn-tradeで個体の発生用ノードへ結んだ品物に指定する */
                                                price?: {
                                                    /** Format: uuid */
                                                    seriesId: string;
                                                    label: string;
                                                    count: number;
                                                };
                                                minCount: number;
                                                maxCount: number;
                                            } | {
                                                /** @enum {string} */
                                                kind: "instant-npc" | "existence" | "script" | "event";
                                                species: string;
                                                description: string;
                                                probability: number;
                                                /** @description 出現個体が品物と引き換えに受け取る代価の系列・呼称・個数。spawn-tradeで個体の発生用ノードへ結んだ品物に指定する */
                                                price?: {
                                                    /** Format: uuid */
                                                    seriesId: string;
                                                    label: string;
                                                    count: number;
                                                };
                                                count: number;
                                            };
                                            placeItemReferences?: {
                                                quote: string;
                                                /** Format: uuid */
                                                itemId: string;
                                                label: string;
                                            }[];
                                            /** @description 本人以外で読める参加者。allはその場の全員、配列は指定した人物だけで、空なら本人だけ。省くと、手にしている物と状態は全員、技能と保管先の中身は本人だけ */
                                            viewers?: "all" | string[];
                                        } | {
                                            /** Format: uuid */
                                            id: string;
                                            text: string;
                                            /** @enum {string} */
                                            kind: "event";
                                            appearances?: {
                                                /** @enum {string} */
                                                kind: "instant-npc" | "existence" | "script" | "event";
                                                species: string;
                                                description: string;
                                                /** Format: uuid */
                                                id: string;
                                                summons?: string;
                                                /** @description 出現した一団の個体数、または一つにまとまった物品の個数 */
                                                count?: number;
                                                /**
                                                 * Format: uuid
                                                 * @description 出現させた発生用ノード。個体が死亡したときのドロップの抽選に使う
                                                 */
                                                ruleId?: string;
                                                /** @description この時刻を過ぎると、その場の発見物から消える。拾った物は消えない */
                                                until?: number;
                                            }[];
                                            instantActor?: {
                                                /** Format: uuid */
                                                id: string;
                                                /** Format: uuid */
                                                sourceEventId: string;
                                            };
                                            instantTarget?: {
                                                /** Format: uuid */
                                                id: string;
                                                /** Format: uuid */
                                                sourceEventId: string;
                                            };
                                            instantReduction?: {
                                                /** Format: uuid */
                                                targetId: string;
                                                /** @enum {string} */
                                                kind: "death" | "separation";
                                                count: number;
                                                remaining: number;
                                                /** Format: uuid */
                                                separatedId?: string;
                                            };
                                            period: {
                                                from: number;
                                                until?: number;
                                            };
                                        } | {
                                            /** Format: uuid */
                                            id: string;
                                            text: string;
                                            /** @enum {string} */
                                            kind: "condition";
                                            expression: components["schemas"]["WorldConditionExpression"];
                                            /** Format: uuid */
                                            stateId?: string;
                                            /** Format: uuid */
                                            reservationId?: string;
                                            until?: number;
                                        })[];
                                        edges: {
                                            /** Format: uuid */
                                            id: string;
                                            /** @enum {string} */
                                            kind: "has" | "effect" | "happen" | "see" | "interpret" | "status" | "required";
                                            /** Format: uuid */
                                            source: string;
                                            /** Format: uuid */
                                            target: string;
                                            /**
                                             * @description status/interpretはcontentかabout。hasの役割なしは、存在へ向くと物品を持つこと、記述へ向くと記録やメモを持つこと。useは家・場所の保管先の登録。use・skill・summaryと物品を持つhasは実行側だけが記録する
                                             * @enum {string}
                                             */
                                            role?: "content" | "about" | "use" | "skill" | "summary";
                                            /** @description 関係の内容。seeでは受容本文。status/contentでtext=locationは主体の現在の所在専用のscriptを示し、status/aboutで場所を参照する */
                                            text?: string;
                                            period: {
                                                from: number;
                                                until?: number;
                                            };
                                            observation?: {
                                                /** @description 受容した側面・範囲。textがない場合は、受容内容の本文も含める */
                                                aspect: string;
                                                through: number;
                                                /** @default [] */
                                                sourceIds: string[];
                                                /** @default [] */
                                                pathIds: string[];
                                                /** @description サーバーが確定時に保存する版。モデルからの値は使用しない */
                                                versions?: {
                                                    [key: string]: number;
                                                };
                                            };
                                            splitDescription?: {
                                                /** Format: uuid */
                                                originEdge: string | null;
                                                /** Format: uuid */
                                                source: string;
                                            };
                                            stateOrigin?: {
                                                /** Format: uuid */
                                                requestId: string;
                                                /** Format: uuid */
                                                actorId: string;
                                                /** Format: uuid */
                                                attachedItemId?: string;
                                                /** @enum {boolean} */
                                                affectsMovement?: true;
                                            };
                                            /** Format: uuid */
                                            placeDescriptionOrigin?: string;
                                            commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                            /** @description 状態が続く本人の手番数。実行側だけが記録する */
                                            turns?: number;
                                            /** @description この状態が解除される条件。実行側だけが記録する */
                                            release?: string;
                                        }[];
                                        endEdges: string[];
                                    };
                                };
                                receiptResult?: {
                                    /** Format: uuid */
                                    applicationId: string;
                                    /** @enum {string} */
                                    outcome: "accepted" | "rejected" | "expired" | "cancelled";
                                    turn: number;
                                    /** Format: date-time */
                                    at: string;
                                    message: string;
                                    code?: string;
                                    rejectedBy?: {
                                        /** Format: uuid */
                                        actorId: string;
                                        name: string;
                                    };
                                    unanswered?: string[];
                                };
                            };
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/reports": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                    laws?: "1";
                    lawId?: string;
                    before?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            date: string;
                            version: number;
                            dailyLimit: number;
                            turnsPerReport: number;
                            maxCharacters: number;
                            turns: number;
                            sent: number;
                            allowance: number;
                            available: number;
                            laws?: {
                                items: {
                                    /** Format: uuid */
                                    lawId: string;
                                    /** Format: uuid */
                                    revision: string;
                                    law: {
                                        name: string;
                                        /** @enum {string} */
                                        scope: "generate" | "learn" | "increase-count" | "state" | "explore" | "oppose" | "seize" | "demand" | "change";
                                        /** @description この仕組みが使える条件。Jevが今回の手順と根拠を照合する */
                                        condition: string;
                                        /** @description この条件で認める成果や変化の範囲 */
                                        outcome: string;
                                        /** @description 成功上限に加える補正。基礎法則で出目の範囲に収める */
                                        adjustment: number;
                                        /** @description 1案で認める成果数 */
                                        maxOutput: number;
                                        requireSkill?: boolean;
                                        requireMaterial?: boolean;
                                        /** @description 申請に必要な最小所要時間（実時間の分） */
                                        minMinutes?: number;
                                        /** @description changeの法則を、SPを使わず抽選もせずに使えるようにする。条件の照合もしない。運営者が定義全体を渡すときだけ指定でき、requireSkill・requireMaterialとは併用できない（ADR-227） */
                                        free?: boolean;
                                        /** @description changeの法則を使える場所のID。省くとどこでも使える */
                                        places?: string[];
                                        /** @description changeの法則を使う本人が、相手や行き先を選ぶ枠 */
                                        slots?: {
                                            name: string;
                                            /** @description 選ぶときに本人へ示す見出し */
                                            label: string;
                                            /** @description 選べる相手。存在のIDか、actor（本人）・people（同席者）・items（手持ちの品）・skills（本人の技能）・states（本人の状態）・nearby（その場の物）。今いる場所は候補に出ない。前の枠を$枠の名前で1つだけ書くと、その枠で選んだ物と対になる物（同じ人が最初に得た、同じ名前の、別の場所に置かれた物）を選ぶ */
                                            from: (string | ("actor" | "people" | "items" | "skills" | "states" | "nearby"))[];
                                            /** @description この語を名前に含む相手だけを選べるようにする */
                                            nameIncludes?: string;
                                        }[];
                                        /** @description changeの法則を使うと起きる変化。操作のlocate・create・move・learn・update・consumeと、{type:"state",targetId,text,minutes?}、{type:"end",stateId}で書く。IDの代わりに、本人を$actor、使った場所を$here、選ばせる相手を$枠の名前、対になる物を選ぶ枠ではその物のある場所を$枠の名前.placeで書ける */
                                        effects?: {
                                            [key: string]: unknown;
                                        }[];
                                    };
                                }[];
                                /** Format: uuid */
                                next: string | null;
                            };
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        text: string;
                        law?: {
                            name: string;
                            /** @enum {string} */
                            scope: "generate" | "learn" | "increase-count" | "state" | "explore" | "oppose" | "seize" | "demand" | "change";
                            /** @description この仕組みが使える条件。Jevが今回の手順と根拠を照合する */
                            condition: string;
                            /** @description この条件で認める成果や変化の範囲 */
                            outcome: string;
                            /** @description 成功上限に加える補正。基礎法則で出目の範囲に収める */
                            adjustment: number;
                            /** @description 1案で認める成果数 */
                            maxOutput: number;
                            requireSkill?: boolean;
                            requireMaterial?: boolean;
                            /** @description 申請に必要な最小所要時間（実時間の分） */
                            minMinutes?: number;
                            /** @description changeの法則を、SPを使わず抽選もせずに使えるようにする。条件の照合もしない。運営者が定義全体を渡すときだけ指定でき、requireSkill・requireMaterialとは併用できない（ADR-227） */
                            free?: boolean;
                            /** @description changeの法則を使える場所のID。省くとどこでも使える */
                            places?: string[];
                            /** @description changeの法則を使う本人が、相手や行き先を選ぶ枠 */
                            slots?: {
                                name: string;
                                /** @description 選ぶときに本人へ示す見出し */
                                label: string;
                                /** @description 選べる相手。存在のIDか、actor（本人）・people（同席者）・items（手持ちの品）・skills（本人の技能）・states（本人の状態）・nearby（その場の物）。今いる場所は候補に出ない。前の枠を$枠の名前で1つだけ書くと、その枠で選んだ物と対になる物（同じ人が最初に得た、同じ名前の、別の場所に置かれた物）を選ぶ */
                                from: (string | ("actor" | "people" | "items" | "skills" | "states" | "nearby"))[];
                                /** @description この語を名前に含む相手だけを選べるようにする */
                                nameIncludes?: string;
                            }[];
                            /** @description changeの法則を使うと起きる変化。操作のlocate・create・move・learn・update・consumeと、{type:"state",targetId,text,minutes?}、{type:"end",stateId}で書く。IDの代わりに、本人を$actor、使った場所を$here、選ばせる相手を$枠の名前、対になる物を選ぶ枠ではその物のある場所を$枠の名前.placeで書ける */
                            effects?: {
                                [key: string]: unknown;
                            }[];
                        };
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            date: string;
                            version: number;
                            dailyLimit: number;
                            turnsPerReport: number;
                            maxCharacters: number;
                            turns: number;
                            sent: number;
                            allowance: number;
                            available: number;
                            laws?: {
                                items: {
                                    /** Format: uuid */
                                    lawId: string;
                                    /** Format: uuid */
                                    revision: string;
                                    law: {
                                        name: string;
                                        /** @enum {string} */
                                        scope: "generate" | "learn" | "increase-count" | "state" | "explore" | "oppose" | "seize" | "demand" | "change";
                                        /** @description この仕組みが使える条件。Jevが今回の手順と根拠を照合する */
                                        condition: string;
                                        /** @description この条件で認める成果や変化の範囲 */
                                        outcome: string;
                                        /** @description 成功上限に加える補正。基礎法則で出目の範囲に収める */
                                        adjustment: number;
                                        /** @description 1案で認める成果数 */
                                        maxOutput: number;
                                        requireSkill?: boolean;
                                        requireMaterial?: boolean;
                                        /** @description 申請に必要な最小所要時間（実時間の分） */
                                        minMinutes?: number;
                                        /** @description changeの法則を、SPを使わず抽選もせずに使えるようにする。条件の照合もしない。運営者が定義全体を渡すときだけ指定でき、requireSkill・requireMaterialとは併用できない（ADR-227） */
                                        free?: boolean;
                                        /** @description changeの法則を使える場所のID。省くとどこでも使える */
                                        places?: string[];
                                        /** @description changeの法則を使う本人が、相手や行き先を選ぶ枠 */
                                        slots?: {
                                            name: string;
                                            /** @description 選ぶときに本人へ示す見出し */
                                            label: string;
                                            /** @description 選べる相手。存在のIDか、actor（本人）・people（同席者）・items（手持ちの品）・skills（本人の技能）・states（本人の状態）・nearby（その場の物）。今いる場所は候補に出ない。前の枠を$枠の名前で1つだけ書くと、その枠で選んだ物と対になる物（同じ人が最初に得た、同じ名前の、別の場所に置かれた物）を選ぶ */
                                            from: (string | ("actor" | "people" | "items" | "skills" | "states" | "nearby"))[];
                                            /** @description この語を名前に含む相手だけを選べるようにする */
                                            nameIncludes?: string;
                                        }[];
                                        /** @description changeの法則を使うと起きる変化。操作のlocate・create・move・learn・update・consumeと、{type:"state",targetId,text,minutes?}、{type:"end",stateId}で書く。IDの代わりに、本人を$actor、使った場所を$here、選ばせる相手を$枠の名前、対になる物を選ぶ枠ではその物のある場所を$枠の名前.placeで書ける */
                                        effects?: {
                                            [key: string]: unknown;
                                        }[];
                                    };
                                }[];
                                /** Format: uuid */
                                next: string | null;
                            };
                            /** Format: uuid */
                            id: string;
                            /** Format: date-time */
                            createdAt: string;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/inventory/description": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query: {
                    actorId?: string;
                    itemId: string;
                    after?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            origin: string | null;
                            definition?: string;
                            states: string[];
                            inherited: string[];
                            next: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/inventory/contents": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query: {
                    actorId?: string;
                    containerId: string;
                    after?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            items: {
                                /** Format: uuid */
                                id: string;
                                label: string;
                                count?: number;
                                unitsPerSlot?: number | "unlimited";
                                slots: number;
                                totalSlots: number;
                                states?: string[];
                            }[];
                            /** Format: uuid */
                            next: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/inventory/bundles": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        action: "create";
                        label: string;
                        itemIds: string[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        action: "add";
                        /** Format: uuid */
                        bundleId: string;
                        itemIds: string[];
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        action: "release";
                        /** Format: uuid */
                        bundleId: string;
                        /** Format: uuid */
                        itemId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        storageId: string;
                        /** @enum {string} */
                        action: "dissolve";
                        /** Format: uuid */
                        bundleId: string;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            bundleId: string;
                            itemCount: number;
                            normalSlots: number;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/notices": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            notices: {
                                /** Format: uuid */
                                id: string;
                                /** Format: date-time */
                                at: string;
                                text: string;
                                unread: boolean;
                            }[];
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/notices/filtered": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query: {
                    actorId?: string;
                    category: "operator" | "message" | "friend" | "system";
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            notices: {
                                /** Format: uuid */
                                id: string;
                                /** Format: date-time */
                                at: string;
                                text: string;
                                unread: boolean;
                            }[];
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/npc-base-list": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                    after?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            items: {
                                /** Format: uuid */
                                targetId: string;
                                name: string | null;
                                location: {
                                    place: string;
                                    /** Format: date-time */
                                    checkedAt: string;
                                    /** @enum {boolean} */
                                    atBase?: true;
                                } | null;
                                /** @enum {string} */
                                message?: "確認できません";
                            }[];
                            /** Format: uuid */
                            next: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        action: "add" | "remove";
                        /** Format: uuid */
                        targetId: string;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            targetId: string;
                            /** @enum {string} */
                            state: "added" | "removed";
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/friends": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query: {
                    actorId?: string;
                    targetId: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            available: boolean;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        action: "propose" | "remove";
                        /** Format: uuid */
                        targetId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        action: "accept" | "decline" | "withdraw";
                        /** Format: uuid */
                        offerId: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        action: "message";
                        /** Format: uuid */
                        targetId: string;
                        text: string;
                        /** @description 合流の申し出として、応じ方の案内を添える */
                        join?: boolean;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /**
                             * Format: uuid
                             * @description 提案ID。伝言では相手に届いた通知のID
                             */
                            offerId: string;
                            /** Format: uuid */
                            proposerId: string;
                            /** Format: uuid */
                            recipientId: string;
                            /** @enum {string} */
                            state: "pending" | "accepted" | "declined" | "withdrawn" | "removed" | "sent";
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/appointments": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            appointments: {
                                /** Format: uuid */
                                appointmentId: string;
                                /** Format: date-time */
                                at: string;
                                text: string;
                                /**
                                 * Format: date-time
                                 * @description 本人の notices へ知らせる時刻
                                 */
                                notifyAt: string;
                                /** @description この日時の知らせを届けたか */
                                notified: boolean;
                            }[];
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        action: "add";
                        /** Format: date-time */
                        at: string;
                        text: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        action: "change";
                        /** Format: uuid */
                        appointmentId: string;
                        /** Format: date-time */
                        at?: string;
                        text?: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        action: "cancel";
                        /** Format: uuid */
                        appointmentId: string;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            appointmentId: string;
                            /** Format: date-time */
                            at: string;
                            text: string;
                            /**
                             * Format: date-time
                             * @description 本人の notices へ知らせる時刻
                             */
                            notifyAt: string;
                            /** @description この日時の知らせを届けたか */
                            notified: boolean;
                            /** @enum {string} */
                            state: "scheduled" | "cancelled";
                            message: string;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/board": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                    before?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            placeId: string;
                            place: string;
                            /** @description 新しい順。撤去した記録を含む */
                            posts: {
                                /** Format: uuid */
                                postId: string;
                                /** Format: uuid */
                                placeId: string;
                                /** Format: uuid */
                                authorId: string;
                                author: string;
                                /** @description 撤去した伝言にはない */
                                text?: string;
                                /** Format: date-time */
                                postedAt: string;
                                /** @description 最後の書き換え */
                                edited?: {
                                    /** Format: date-time */
                                    at: string;
                                    /**
                                     * @description authorは投稿者、operatorは運営
                                     * @enum {string}
                                     */
                                    by: "author" | "operator";
                                };
                                removed?: {
                                    /** Format: date-time */
                                    at: string;
                                    /**
                                     * @description authorは投稿者、operatorは運営
                                     * @enum {string}
                                     */
                                    by: "author" | "operator";
                                };
                            }[];
                            /** Format: uuid */
                            next: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        action: "post";
                        text: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        action: "edit";
                        /** Format: uuid */
                        postId: string;
                        text: string;
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /** @enum {string} */
                        action: "remove";
                        /** Format: uuid */
                        postId: string;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            postId: string;
                            /** @enum {string} */
                            state: "posted" | "edited" | "removed";
                            message: string;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/viewers": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        references?: {
                            [key: string]: string;
                        };
                        /**
                         * Format: uuid
                         * @description 本人の物・保管先・技能・状態のID。orderとは一緒に使わない
                         */
                        targetId?: string;
                        /** @description 本人以外で読める参加者。allはその場の全員、配列は指定した人物だけで、空なら本人だけ */
                        viewers?: "all" | string[];
                        /** @description targetIdの技能の種類。本人の技能の一覧は種類ごとにまとまって並ぶ。空なら種類を外す */
                        group?: string;
                        /** @description 本人の技能のIDを、一覧に出したい順に並べたもの。書かなかった技能は後ろに続く */
                        order?: string[];
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            references?: {
                                [key: string]: string;
                            };
                            /**
                             * Format: uuid
                             * @description 本人の物・保管先・技能・状態のID。orderとは一緒に使わない
                             */
                            targetId?: string;
                            /** @description 本人以外で読める参加者。allはその場の全員、配列は指定した人物だけで、空なら本人だけ */
                            viewers?: "all" | string[];
                            /** @description targetIdの技能の種類。本人の技能の一覧は種類ごとにまとまって並ぶ。空なら種類を外す */
                            group?: string;
                            /** @description 本人の技能のIDを、一覧に出したい順に並べたもの。書かなかった技能は後ろに続く */
                            order?: string[];
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/npc-promotions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    before?: string;
                    after?: string;
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            [key: string]: unknown;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/npc-mode": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            active: boolean;
                            summary: string;
                            scenes: {
                                /** Format: uuid */
                                sceneId: string;
                                /** @enum {string|null} */
                                handoff: "available" | "processing" | null;
                                log: {
                                    /** @enum {string} */
                                    kind: "observation" | "intent";
                                    text: string;
                                }[];
                            }[];
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        /** @enum {string} */
                        command: "away" | "return";
                    } | {
                        /** Format: uuid */
                        requestId: string;
                        /** @enum {string} */
                        command: "join" | "decline";
                        /** Format: uuid */
                        sceneId: string;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            active: boolean;
                            summary: string;
                            scenes: {
                                /** Format: uuid */
                                sceneId: string;
                                /** @enum {string|null} */
                                handoff: "available" | "processing" | null;
                                log: {
                                    /** @enum {string} */
                                    kind: "observation" | "intent";
                                    text: string;
                                }[];
                            }[];
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/presence": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: {
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        connectionId: string;
                        active: boolean;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            connectionId: string;
                            active: boolean;
                            /** @enum {string} */
                            kind: "human" | "bot";
                            /** Format: date-time */
                            expiresAt: string;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/scene/inbox": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    actorId?: string;
                    after?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            viewerId: string;
                            /** @default [] */
                            opportunities: {
                                /** Format: uuid */
                                id: string;
                                /** Format: uuid */
                                sceneId: string;
                                /** Format: uuid */
                                sourceInputId: string;
                                /** @enum {boolean} */
                                nextInput?: true;
                                /** Format: date-time */
                                deadline: string;
                                seenEventIds: string[];
                                context: string[];
                            }[];
                            /** @default [] */
                            proposals: {
                                /** Format: uuid */
                                id: string;
                                /** Format: uuid */
                                sceneId: string;
                                /** Format: date-time */
                                deadline: string;
                            }[];
                            invitations: {
                                /** Format: uuid */
                                id: string;
                                /** Format: uuid */
                                sceneId: string;
                                /** Format: date-time */
                                deadline: string;
                                context: string[];
                            }[];
                            items: {
                                id: string;
                                /** Format: uuid */
                                sceneId: string | null;
                                /** @enum {string} */
                                kind: "invitation" | "invitation_closed" | "participation_settled" | "scene_ready" | "scene_started" | "participant_left" | "result" | "presence_inactive" | "opportunity" | "end_proposal" | "paused";
                                /** Format: uuid */
                                invitationId?: string;
                                contact?: boolean;
                                /** @enum {string} */
                                contactOutcome?: "delivered" | "unreachable" | "unanswered";
                                /** Format: uuid */
                                opportunityId?: string;
                                /** Format: uuid */
                                sourceInputId?: string;
                                /** Format: uuid */
                                proposalId?: string;
                                /** Format: uuid */
                                requestId?: string;
                                /** @enum {string} */
                                answer?: "accepted" | "declined" | "expired";
                                /** Format: date-time */
                                deadline?: string;
                                context?: string[];
                            }[];
                            next: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/actions": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        actionText: string;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                202: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            /** Format: uuid */
                            viewerId: string;
                            /** Format: uuid */
                            runId: string | null;
                            at: number;
                            /** @enum {string} */
                            state: "ready" | "running" | "paused";
                            error: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/play/resume": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                202: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            /** Format: uuid */
                            viewerId: string;
                            /** Format: uuid */
                            runId: string | null;
                            at: number;
                            /** @enum {string} */
                            state: "ready" | "running" | "paused";
                            error: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/cursor": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query: {
                    role: "admin" | "player";
                    actorId?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            cursor: string;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/player-cli/latest": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            version: string;
                            node: string;
                            /** Format: starts_with */
                            downloadUrl: string;
                            sha256: string;
                            sizeBytes: number;
                            /** Format: starts_with */
                            setupUrl: string;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/account": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            member: {
                                /** Format: uuid */
                                id: string;
                                /** @enum {string} */
                                role: "admin" | "user";
                                banned: boolean;
                                /** Format: date-time */
                                createdAt: string;
                            } | null;
                            inviteRequired: boolean;
                            bootstrapAvailable: boolean;
                            legalConsentRequired: boolean;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/commerce-disclosure": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            disclosure: {
                                /** @description サービス名 */
                                serviceName: string;
                                /** @description 販売事業者 */
                                seller: string;
                                /** @description 運営統括責任者 */
                                manager: string;
                                /**
                                 * Format: email
                                 * @description 問い合わせメール
                                 */
                                email: string;
                                /** @description 所在地 */
                                address: string | null;
                                /** @description 電話番号 */
                                phone: string | null;
                                /** @description 提供内容・無料枠と有料枠の違い */
                                offering: string;
                                /** @description 月額プラン */
                                plans: {
                                    /** @description 月額料金（円・税込） */
                                    monthlyPriceYen: number;
                                    /** @description 1日あたりのSP */
                                    paidDailySp: number;
                                    /**
                                     * @description 1口で適用できるプレイヤー数
                                     * @default 1
                                     */
                                    playersPerUnit: number;
                                }[];
                                /** @description 無料参加の1日あたりのSP */
                                freeDailySp: number;
                                /** @description 料金以外に必要な費用 */
                                additionalCosts: string;
                                /** @description 支払い方法 */
                                paymentMethods: string;
                                /** @description 支払い時期 */
                                paymentTiming: string;
                                /** @description 利用開始時期・加入当日のSP */
                                serviceStart: string;
                                /** @description 解約 */
                                cancellation: string;
                                /** @description 返金 */
                                refunds: string;
                                /** @description 参加条件・動作環境 */
                                requirements: string;
                                /** @description 決済用の短文（加入当日のSPと解約期限を含む） */
                                checkoutTerms?: {
                                    /** @description 支払い方法 */
                                    paymentMethods: string;
                                    /** @description 支払い時期 */
                                    paymentTiming: string;
                                    /** @description 利用開始時期・加入当日のSP */
                                    serviceStart: string;
                                    /** @description 解約 */
                                    cancellation: string;
                                    /** @description 返金 */
                                    refunds: string;
                                };
                                /** @description 募集期限・販売数量 */
                                offerPeriod: string | null;
                            } | null;
                            supportUrl?: string;
                            /** @description Webで許可を得てから使うGA4の測定ID */
                            analyticsId?: string;
                            /** @description 課金の対象の世界があり、利用プランの画面を案内できる */
                            billed: boolean;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/account/spectating": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            public: boolean;
                            publicDiceBasis: boolean;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        public?: boolean;
                        publicDiceBasis?: boolean;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            public: boolean;
                            publicDiceBasis: boolean;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/operations": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        command: {
                            /** @enum {string} */
                            operation: "inspection.select";
                            selection: {
                                /** Format: uuid */
                                worldId: string;
                                /** Format: uuid */
                                userId: string | null;
                                /** Format: uuid */
                                actorId: string;
                                /** Format: uuid */
                                endSceneId: string;
                                n: number;
                                /**
                                 * @default presentation-v3
                                 * @enum {string}
                                 */
                                metricVersion?: "presentation-v1" | "presentation-v2" | "presentation-v3";
                                /**
                                 * @default {
                                 *       "version": "unit-v1",
                                 *       "values": {
                                 *         "node": 1,
                                 *         "edge": 1,
                                 *         "aspect": 1,
                                 *         "update": 1
                                 *       },
                                 *       "rationale": "全区分1の未校正の基準値。満足度や意味的重要度を表さない。"
                                 *     }
                                 */
                                weights?: {
                                    version: string;
                                    values: {
                                        node: number;
                                        edge: number;
                                        aspect: number;
                                        update: number;
                                    };
                                    rationale: string;
                                };
                                /** @default 0 */
                                lowThreshold?: number;
                            };
                        } | {
                            /** @enum {string} */
                            operation: "inspection.read";
                            /** Format: uuid */
                            worldId: string;
                            manifestId: string;
                            after?: number;
                        } | {
                            /** @enum {string} */
                            operation: "inspection.evaluate";
                            /** Format: uuid */
                            worldId: string;
                            manifestId: string;
                            configuration: {
                                configurationVersion: number;
                                /** @enum {string} */
                                target: "default" | "resolution";
                                budgetUsd: number;
                            };
                        } | {
                            /** @enum {string} */
                            operation: "inspection.evaluation";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            id: string;
                        } | {
                            /** @enum {string} */
                            operation: "inspection.history";
                            query: {
                                /** Format: uuid */
                                worldId: string;
                                /** Format: date-time */
                                from: string;
                                /** Format: date-time */
                                to: string;
                                /** Format: uuid */
                                userId?: string | null;
                                /** Format: uuid */
                                actorId?: string;
                                n?: number;
                                metricVersion?: string;
                                weightVersion?: string;
                                model?: string;
                                configurationVersion?: number;
                                after?: number;
                            };
                        } | {
                            /** @enum {string} */
                            operation: "inspection.settings";
                            /** Format: uuid */
                            worldId: string;
                        } | {
                            /** @enum {string} */
                            operation: "inspection.configure";
                            /** Format: uuid */
                            worldId: string;
                            configuration: {
                                enabled: boolean;
                                intervalMinutes: number;
                                periodHours: number;
                                n: number;
                                lowThreshold: number;
                                weights: {
                                    version: string;
                                    values: {
                                        node: number;
                                        edge: number;
                                        aspect: number;
                                        update: number;
                                    };
                                    rationale: string;
                                };
                                evaluation: {
                                    configurationVersion: number;
                                    /** @enum {string} */
                                    target: "default" | "resolution";
                                    budgetUsd: number;
                                } | null;
                                sampleCount: number;
                            };
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "requests.read";
                            /** Format: uuid */
                            id: string;
                        } | {
                            /** @enum {string} */
                            operation: "mcp.clients.list";
                            /** Format: uuid */
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "mcp.clients.put";
                            /** Format: uuid */
                            clientId: string;
                            configuration: {
                                name: string;
                                enabled: boolean;
                                redirectUris: string[];
                                scopes: string[];
                                /** @description OAuthの同意画面で登録済みの全操作権限をまとめて要求する */
                                requestAllScopes?: boolean;
                                worldIds: string[] | null;
                            };
                            advertisedReadScopes?: string[];
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "mcp.grants.list";
                            /** Format: uuid */
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "mcp.grants.revoke";
                            /** Format: uuid */
                            grantId: string;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "worlds.list";
                            /** Format: uuid */
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "worlds.read";
                            /** Format: uuid */
                            worldId: string;
                        } | {
                            /** @enum {string} */
                            operation: "worlds.records";
                            /** Format: uuid */
                            worldId: string;
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "worlds.create";
                            prompt: string;
                            playerSettings?: string;
                            budgetUsd: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "worlds.command";
                            /** Format: uuid */
                            worldId: string;
                            command: {
                                /** @enum {string} */
                                command: "advance";
                                /** @description 管理者が追加する期間。ミリ秒表記で、1日以上かつ1日の整数倍 */
                                duration: number;
                            } | {
                                /** @enum {string} */
                                command: "resume" | "finish";
                            };
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "worlds.graph";
                            /** Format: uuid */
                            worldId: string;
                            query: {
                                /** @enum {string} */
                                kind: "inventory";
                                minCount: number;
                                standard?: boolean;
                            } | {
                                /** @enum {string} */
                                kind: "edge";
                                /** Format: uuid */
                                id: string;
                            } | {
                                /** @enum {string} */
                                kind: "nodes";
                                /** Format: uuid */
                                after?: string;
                                /** @description 出現設定（発生用ノード）だけを、指定した条件で絞って読む */
                                spawn?: {
                                    /** @description 呼称・説明・本文のどれかに含まれる文字列 */
                                    name?: string;
                                    /** @description 出現設定を直接結んだ場所のID、または場所の名前の全体 */
                                    place?: string;
                                };
                            } | {
                                /** @enum {string} */
                                kind: "node";
                                /** Format: uuid */
                                id: string;
                                at?: number;
                            } | {
                                /** @enum {string} */
                                kind: "relations";
                                /** Format: uuid */
                                id: string;
                                /** @enum {string} */
                                relation: "has" | "effect" | "happen" | "see" | "interpret" | "status" | "required";
                                /** @enum {string} */
                                direction: "in" | "out";
                                at: number;
                                through?: number;
                                /** Format: uuid */
                                after?: string;
                            } | {
                                /** @enum {string} */
                                kind: "history";
                                /** Format: uuid */
                                id: string;
                                /** @enum {string} */
                                relation: "has" | "effect" | "happen" | "see" | "interpret" | "status" | "required";
                                /** @enum {string} */
                                direction: "in" | "out";
                                through: number;
                                /** @default 0 */
                                from?: number;
                                after?: {
                                    from: number;
                                    /** Format: uuid */
                                    id: string;
                                };
                            } | {
                                /** @enum {string} */
                                kind: "receipts";
                                /** Format: uuid */
                                after?: string;
                            };
                        } | {
                            /** @enum {string} */
                            operation: "worlds.edit";
                            /** Format: uuid */
                            worldId: string;
                            at: number;
                            dependencies: {
                                key: string;
                                version: number;
                            }[];
                            changes: {
                                nodes: ({
                                    /** Format: uuid */
                                    id: string;
                                    /** @description 同一性を参照するための呼称・識別用ラベル。職業・所属・居場所・性質・状態の事実はscriptとstatusで表す */
                                    text: string;
                                    /** @enum {string} */
                                    kind: "existence";
                                    /** @description 物品の個数。無い物品は、個数を数えないひとまとまり */
                                    count?: number;
                                    /**
                                     * Format: uuid
                                     * @description 管理者が指定する物品の系列ID
                                     */
                                    seriesId?: string;
                                    /** @description 召喚石を使うと現れる生物の呼称 */
                                    summons?: string;
                                    unitsPerSlot?: number | "unlimited";
                                    storageLimitSlots?: number;
                                    /** @description 掲示板の場所に同時に貼る依頼の上限。省くと20件。管理者だけが変える */
                                    commissionLimit?: number;
                                    /** @description 身に付けている間、持ち主の手持ち枠に足す枠数。実行側だけが記録する */
                                    carrySlots?: number;
                                    /** @description 消費したときの効果。実行側だけが記録する */
                                    use?: {
                                        /** @description 満たす欲求のID */
                                        satisfies: string[];
                                        /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                        restore?: {
                                            [key: string]: number;
                                        };
                                        buff?: {
                                            /** @description 消費した本人に残る状態の本文 */
                                            text: string;
                                            /** @description 状態が続く手番数 */
                                            turns: number;
                                        };
                                        /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                        leaves?: string;
                                    };
                                    /** @description 本人以外で読める参加者。allはその場の全員、配列は指定した人物だけで、空なら本人だけ。省くと、手にしている物と状態は全員、技能と保管先の中身は本人だけ */
                                    viewers?: "all" | string[];
                                } | {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                    /** @enum {string} */
                                    kind: "script";
                                    name?: string;
                                    derivedFromSkills?: string[];
                                    /** @enum {string} */
                                    type?: "memo" | "draw-source" | "place-series" | "base-policy" | "commission";
                                    basePolicy?: {
                                        /**
                                         * @description openは誰でも、invitedは許可した人物と登録者だけが入れて、預けられる
                                         * @enum {string}
                                         */
                                        access: "open" | "invited";
                                        /** @description この場所に直接いるプレイヤーとユニークNPCの上限 */
                                        capacity?: number;
                                        /** @description 外から入るたびに手持ちから引き、この場所に置く系列品 */
                                        fee?: {
                                            /** Format: uuid */
                                            seriesId: string;
                                            label: string;
                                            count: number;
                                            /** @description trueなら、持っていれば入れて、品は引かない */
                                            keep?: boolean;
                                        };
                                        /** @description 登録者以外が預けられる宛先。publicは誰でも、addressedは指定した人物だけが受け取れる */
                                        pickup?: ("public" | "addressed")[];
                                        /** @description trueなら、登録者以外も、この場所にいる間、ここに置かれた品を自分のために使える */
                                        consume?: boolean;
                                    };
                                    commission?: {
                                        /** @description 掲示板で納める品の呼称と個数 */
                                        item: {
                                            label: string;
                                            count: number;
                                        };
                                        /** @description 1個納めるごとに払う報酬。払うときに生まれる。系列品ならseriesIdとunitsPerSlotを書く */
                                        reward: {
                                            label: string;
                                            count: number;
                                            /** Format: uuid */
                                            seriesId?: string;
                                            unitsPerSlot?: number | "unlimited";
                                        };
                                    };
                                    /** @description 場所の系統に適用した環境のプリセットの名前。管理者だけが変える */
                                    environment?: string;
                                    instantProfile?: {
                                        items: {
                                            label: string;
                                            count: number;
                                            /** Format: uuid */
                                            seriesId?: string;
                                            unitsPerSlot?: number | "unlimited";
                                            price?: {
                                                /** Format: uuid */
                                                seriesId: string;
                                                label: string;
                                                count: number;
                                            };
                                        }[];
                                        skills: {
                                            name: string;
                                            text: string;
                                        }[];
                                        states: string[];
                                        /** @description 現れた時点で世界のダイスを振り、出目がこの値以下なら同席者に敵対する */
                                        hostileThrough?: number;
                                        /** @description 敵対しなかった出目がこの値以下なら同席者を警戒する。どちらでもなければ友好的に振る舞う */
                                        waryThrough?: number;
                                        /** @description この個体への対抗の成功上限に足す補正。負の値ほど手ごわい。省略は0 */
                                        opposedAdjustment?: number;
                                    };
                                    drawTable?: {
                                        /** Format: uuid */
                                        versionId: string;
                                        /** Format: uuid */
                                        managerId: string;
                                        entries: {
                                            /** Format: uuid */
                                            entryId: string;
                                            weight: number;
                                            result: {
                                                /** @enum {string} */
                                                kind: "item";
                                                label: string;
                                                /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                                                summons?: string;
                                            } | {
                                                /** @enum {string} */
                                                kind: "skill";
                                                text: string;
                                            } | {
                                                /** @enum {string} */
                                                kind: "message";
                                                text: string;
                                            } | {
                                                /** @enum {string} */
                                                kind: "stock";
                                                /** Format: uuid */
                                                storageId: string;
                                                /** Format: uuid */
                                                itemId: string;
                                                count: number;
                                            };
                                            /** @description 当たった後に景品を得るための試み。指定すると、当たった人の技能と持ち物を材料にダイスを振り、成功したときだけ景品を渡す */
                                            attempt?: string;
                                            /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                            fumble?: {
                                                text: string;
                                                minutes?: number;
                                                release?: string;
                                            };
                                        }[];
                                        /** @description 公開時に判定した景品ごとの召喚先 */
                                        summons?: {
                                            [key: string]: string;
                                        };
                                        price: {
                                            /**
                                             * Format: uuid
                                             * @description 代価を受け取る保管先。省くと、持っていれば引ける条件になり、品は渡さない
                                             */
                                            storageId?: string;
                                            /** Format: uuid */
                                            paymentSeriesId: string;
                                            paymentLabel: string;
                                            count: number;
                                        } | null;
                                        /** @description 在庫の景品の残りがこの回数分以下になった抽選で、管理者へお知らせを送る。省くと送らない */
                                        lowStock?: number;
                                    };
                                    /** @description 説明式の抽選器で設定者が用意する非公開の景品候補。各候補を同じ確率で引く */
                                    drawCandidates?: ({
                                        /** @enum {string} */
                                        kind: "item";
                                        label: string;
                                        /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                                        summons?: string;
                                    } | {
                                        /** @enum {string} */
                                        kind: "skill";
                                        text: string;
                                    })[];
                                    spawn?: {
                                        /** @enum {string} */
                                        kind: "instant-npc" | "existence" | "script" | "event";
                                        species: string;
                                        description: string;
                                        probability: number;
                                        /** @description 出現個体が品物と引き換えに受け取る代価の系列・呼称・個数。spawn-tradeで個体の発生用ノードへ結んだ品物に指定する */
                                        price?: {
                                            /** Format: uuid */
                                            seriesId: string;
                                            label: string;
                                            count: number;
                                        };
                                        minCount: number;
                                        maxCount: number;
                                    } | {
                                        /** @enum {string} */
                                        kind: "instant-npc" | "existence" | "script" | "event";
                                        species: string;
                                        description: string;
                                        probability: number;
                                        /** @description 出現個体が品物と引き換えに受け取る代価の系列・呼称・個数。spawn-tradeで個体の発生用ノードへ結んだ品物に指定する */
                                        price?: {
                                            /** Format: uuid */
                                            seriesId: string;
                                            label: string;
                                            count: number;
                                        };
                                        count: number;
                                    };
                                    placeItemReferences?: {
                                        quote: string;
                                        /** Format: uuid */
                                        itemId: string;
                                        label: string;
                                    }[];
                                    /** @description 本人以外で読める参加者。allはその場の全員、配列は指定した人物だけで、空なら本人だけ。省くと、手にしている物と状態は全員、技能と保管先の中身は本人だけ */
                                    viewers?: "all" | string[];
                                } | {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                    /** @enum {string} */
                                    kind: "event";
                                    appearances?: {
                                        /** @enum {string} */
                                        kind: "instant-npc" | "existence" | "script" | "event";
                                        species: string;
                                        description: string;
                                        /** Format: uuid */
                                        id: string;
                                        summons?: string;
                                        /** @description 出現した一団の個体数、または一つにまとまった物品の個数 */
                                        count?: number;
                                        /**
                                         * Format: uuid
                                         * @description 出現させた発生用ノード。個体が死亡したときのドロップの抽選に使う
                                         */
                                        ruleId?: string;
                                        /** @description この時刻を過ぎると、その場の発見物から消える。拾った物は消えない */
                                        until?: number;
                                    }[];
                                    instantActor?: {
                                        /** Format: uuid */
                                        id: string;
                                        /** Format: uuid */
                                        sourceEventId: string;
                                    };
                                    instantTarget?: {
                                        /** Format: uuid */
                                        id: string;
                                        /** Format: uuid */
                                        sourceEventId: string;
                                    };
                                    instantReduction?: {
                                        /** Format: uuid */
                                        targetId: string;
                                        /** @enum {string} */
                                        kind: "death" | "separation";
                                        count: number;
                                        remaining: number;
                                        /** Format: uuid */
                                        separatedId?: string;
                                    };
                                    period: {
                                        from: number;
                                        until?: number;
                                    };
                                } | {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                    /** @enum {string} */
                                    kind: "condition";
                                    expression: components["schemas"]["WorldConditionExpressionInput"];
                                    /** Format: uuid */
                                    stateId?: string;
                                    /** Format: uuid */
                                    reservationId?: string;
                                    until?: number;
                                })[];
                                /** @default [] */
                                revisions?: ({
                                    /** Format: uuid */
                                    id: string;
                                    /** @description 同一性を参照するための呼称・識別用ラベル。職業・所属・居場所・性質・状態の事実はscriptとstatusで表す */
                                    text: string;
                                    /** @enum {string} */
                                    kind: "existence";
                                    /** @description 物品の個数。無い物品は、個数を数えないひとまとまり */
                                    count?: number;
                                    /**
                                     * Format: uuid
                                     * @description 管理者が指定する物品の系列ID
                                     */
                                    seriesId?: string;
                                    /** @description 召喚石を使うと現れる生物の呼称 */
                                    summons?: string;
                                    unitsPerSlot?: number | "unlimited";
                                    storageLimitSlots?: number;
                                    /** @description 掲示板の場所に同時に貼る依頼の上限。省くと20件。管理者だけが変える */
                                    commissionLimit?: number;
                                    /** @description 身に付けている間、持ち主の手持ち枠に足す枠数。実行側だけが記録する */
                                    carrySlots?: number;
                                    /** @description 消費したときの効果。実行側だけが記録する */
                                    use?: {
                                        /** @description 満たす欲求のID */
                                        satisfies: string[];
                                        /** @description 満たす欲求ごとに、カウンタを戻す手番数。載っていない欲求は最大値まで戻る */
                                        restore?: {
                                            [key: string]: number;
                                        };
                                        buff?: {
                                            /** @description 消費した本人に残る状態の本文 */
                                            text: string;
                                            /** @description 状態が続く手番数 */
                                            turns: number;
                                        };
                                        /** @description 消費した後に手元に残る品の呼称。全部が無くなる品では省く */
                                        leaves?: string;
                                    };
                                    /** @description 本人以外で読める参加者。allはその場の全員、配列は指定した人物だけで、空なら本人だけ。省くと、手にしている物と状態は全員、技能と保管先の中身は本人だけ */
                                    viewers?: "all" | string[];
                                } | {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                    /** @enum {string} */
                                    kind: "script";
                                    name?: string;
                                    derivedFromSkills?: string[];
                                    /** @enum {string} */
                                    type?: "memo" | "draw-source" | "place-series" | "base-policy" | "commission";
                                    basePolicy?: {
                                        /**
                                         * @description openは誰でも、invitedは許可した人物と登録者だけが入れて、預けられる
                                         * @enum {string}
                                         */
                                        access: "open" | "invited";
                                        /** @description この場所に直接いるプレイヤーとユニークNPCの上限 */
                                        capacity?: number;
                                        /** @description 外から入るたびに手持ちから引き、この場所に置く系列品 */
                                        fee?: {
                                            /** Format: uuid */
                                            seriesId: string;
                                            label: string;
                                            count: number;
                                            /** @description trueなら、持っていれば入れて、品は引かない */
                                            keep?: boolean;
                                        };
                                        /** @description 登録者以外が預けられる宛先。publicは誰でも、addressedは指定した人物だけが受け取れる */
                                        pickup?: ("public" | "addressed")[];
                                        /** @description trueなら、登録者以外も、この場所にいる間、ここに置かれた品を自分のために使える */
                                        consume?: boolean;
                                    };
                                    commission?: {
                                        /** @description 掲示板で納める品の呼称と個数 */
                                        item: {
                                            label: string;
                                            count: number;
                                        };
                                        /** @description 1個納めるごとに払う報酬。払うときに生まれる。系列品ならseriesIdとunitsPerSlotを書く */
                                        reward: {
                                            label: string;
                                            count: number;
                                            /** Format: uuid */
                                            seriesId?: string;
                                            unitsPerSlot?: number | "unlimited";
                                        };
                                    };
                                    /** @description 場所の系統に適用した環境のプリセットの名前。管理者だけが変える */
                                    environment?: string;
                                    instantProfile?: {
                                        items: {
                                            label: string;
                                            count: number;
                                            /** Format: uuid */
                                            seriesId?: string;
                                            unitsPerSlot?: number | "unlimited";
                                            price?: {
                                                /** Format: uuid */
                                                seriesId: string;
                                                label: string;
                                                count: number;
                                            };
                                        }[];
                                        skills: {
                                            name: string;
                                            text: string;
                                        }[];
                                        states: string[];
                                        /** @description 現れた時点で世界のダイスを振り、出目がこの値以下なら同席者に敵対する */
                                        hostileThrough?: number;
                                        /** @description 敵対しなかった出目がこの値以下なら同席者を警戒する。どちらでもなければ友好的に振る舞う */
                                        waryThrough?: number;
                                        /** @description この個体への対抗の成功上限に足す補正。負の値ほど手ごわい。省略は0 */
                                        opposedAdjustment?: number;
                                    };
                                    drawTable?: {
                                        /** Format: uuid */
                                        versionId: string;
                                        /** Format: uuid */
                                        managerId: string;
                                        entries: {
                                            /** Format: uuid */
                                            entryId: string;
                                            weight: number;
                                            result: {
                                                /** @enum {string} */
                                                kind: "item";
                                                label: string;
                                                /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                                                summons?: string;
                                            } | {
                                                /** @enum {string} */
                                                kind: "skill";
                                                text: string;
                                            } | {
                                                /** @enum {string} */
                                                kind: "message";
                                                text: string;
                                            } | {
                                                /** @enum {string} */
                                                kind: "stock";
                                                /** Format: uuid */
                                                storageId: string;
                                                /** Format: uuid */
                                                itemId: string;
                                                count: number;
                                            };
                                            /** @description 当たった後に景品を得るための試み。指定すると、当たった人の技能と持ち物を材料にダイスを振り、成功したときだけ景品を渡す */
                                            attempt?: string;
                                            /** @description ファンブル時に本人に残る状態と早期解除条件の任意の案。継続時間は行動の危険の程度で決まり、minutesの指定では変わらない */
                                            fumble?: {
                                                text: string;
                                                minutes?: number;
                                                release?: string;
                                            };
                                        }[];
                                        /** @description 公開時に判定した景品ごとの召喚先 */
                                        summons?: {
                                            [key: string]: string;
                                        };
                                        price: {
                                            /**
                                             * Format: uuid
                                             * @description 代価を受け取る保管先。省くと、持っていれば引ける条件になり、品は渡さない
                                             */
                                            storageId?: string;
                                            /** Format: uuid */
                                            paymentSeriesId: string;
                                            paymentLabel: string;
                                            count: number;
                                        } | null;
                                        /** @description 在庫の景品の残りがこの回数分以下になった抽選で、管理者へお知らせを送る。省くと送らない */
                                        lowStock?: number;
                                    };
                                    /** @description 説明式の抽選器で設定者が用意する非公開の景品候補。各候補を同じ確率で引く */
                                    drawCandidates?: ({
                                        /** @enum {string} */
                                        kind: "item";
                                        label: string;
                                        /** @description 生物や召喚石が景品なら、呼び出す個体の名前 */
                                        summons?: string;
                                    } | {
                                        /** @enum {string} */
                                        kind: "skill";
                                        text: string;
                                    })[];
                                    spawn?: {
                                        /** @enum {string} */
                                        kind: "instant-npc" | "existence" | "script" | "event";
                                        species: string;
                                        description: string;
                                        probability: number;
                                        /** @description 出現個体が品物と引き換えに受け取る代価の系列・呼称・個数。spawn-tradeで個体の発生用ノードへ結んだ品物に指定する */
                                        price?: {
                                            /** Format: uuid */
                                            seriesId: string;
                                            label: string;
                                            count: number;
                                        };
                                        minCount: number;
                                        maxCount: number;
                                    } | {
                                        /** @enum {string} */
                                        kind: "instant-npc" | "existence" | "script" | "event";
                                        species: string;
                                        description: string;
                                        probability: number;
                                        /** @description 出現個体が品物と引き換えに受け取る代価の系列・呼称・個数。spawn-tradeで個体の発生用ノードへ結んだ品物に指定する */
                                        price?: {
                                            /** Format: uuid */
                                            seriesId: string;
                                            label: string;
                                            count: number;
                                        };
                                        count: number;
                                    };
                                    placeItemReferences?: {
                                        quote: string;
                                        /** Format: uuid */
                                        itemId: string;
                                        label: string;
                                    }[];
                                    /** @description 本人以外で読める参加者。allはその場の全員、配列は指定した人物だけで、空なら本人だけ。省くと、手にしている物と状態は全員、技能と保管先の中身は本人だけ */
                                    viewers?: "all" | string[];
                                } | {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                    /** @enum {string} */
                                    kind: "event";
                                    appearances?: {
                                        /** @enum {string} */
                                        kind: "instant-npc" | "existence" | "script" | "event";
                                        species: string;
                                        description: string;
                                        /** Format: uuid */
                                        id: string;
                                        summons?: string;
                                        /** @description 出現した一団の個体数、または一つにまとまった物品の個数 */
                                        count?: number;
                                        /**
                                         * Format: uuid
                                         * @description 出現させた発生用ノード。個体が死亡したときのドロップの抽選に使う
                                         */
                                        ruleId?: string;
                                        /** @description この時刻を過ぎると、その場の発見物から消える。拾った物は消えない */
                                        until?: number;
                                    }[];
                                    instantActor?: {
                                        /** Format: uuid */
                                        id: string;
                                        /** Format: uuid */
                                        sourceEventId: string;
                                    };
                                    instantTarget?: {
                                        /** Format: uuid */
                                        id: string;
                                        /** Format: uuid */
                                        sourceEventId: string;
                                    };
                                    instantReduction?: {
                                        /** Format: uuid */
                                        targetId: string;
                                        /** @enum {string} */
                                        kind: "death" | "separation";
                                        count: number;
                                        remaining: number;
                                        /** Format: uuid */
                                        separatedId?: string;
                                    };
                                    period: {
                                        from: number;
                                        until?: number;
                                    };
                                } | {
                                    /** Format: uuid */
                                    id: string;
                                    text: string;
                                    /** @enum {string} */
                                    kind: "condition";
                                    expression: components["schemas"]["WorldConditionExpressionInput"];
                                    /** Format: uuid */
                                    stateId?: string;
                                    /** Format: uuid */
                                    reservationId?: string;
                                    until?: number;
                                })[];
                                edges: {
                                    /** Format: uuid */
                                    id: string;
                                    /** @enum {string} */
                                    kind: "has" | "effect" | "happen" | "see" | "interpret" | "status" | "required";
                                    /** Format: uuid */
                                    source: string;
                                    /** Format: uuid */
                                    target: string;
                                    /**
                                     * @description status/interpretはcontentかabout。hasの役割なしは、存在へ向くと物品を持つこと、記述へ向くと記録やメモを持つこと。useは家・場所の保管先の登録。use・skill・summaryと物品を持つhasは実行側だけが記録する
                                     * @enum {string}
                                     */
                                    role?: "content" | "about" | "use" | "skill" | "summary";
                                    /** @description 関係の内容。seeでは受容本文。status/contentでtext=locationは主体の現在の所在専用のscriptを示し、status/aboutで場所を参照する */
                                    text?: string;
                                    period: {
                                        from: number;
                                        until?: number;
                                    };
                                    observation?: {
                                        /** @description 受容した側面・範囲。textがない場合は、受容内容の本文も含める */
                                        aspect: string;
                                        through: number;
                                        /** @default [] */
                                        sourceIds?: string[];
                                        /** @default [] */
                                        pathIds?: string[];
                                        /** @description サーバーが確定時に保存する版。モデルからの値は使用しない */
                                        versions?: {
                                            [key: string]: number;
                                        };
                                    };
                                    splitDescription?: {
                                        /** Format: uuid */
                                        originEdge: string | null;
                                        /** Format: uuid */
                                        source: string;
                                    };
                                    stateOrigin?: {
                                        /** Format: uuid */
                                        requestId: string;
                                        /** Format: uuid */
                                        actorId: string;
                                        /** Format: uuid */
                                        attachedItemId?: string;
                                        /** @enum {boolean} */
                                        affectsMovement?: true;
                                    };
                                    /** Format: uuid */
                                    placeDescriptionOrigin?: string;
                                    commandRestrictions?: ("say" | "move" | "vehicle-travel")[];
                                    /** @description 状態が続く本人の手番数。実行側だけが記録する */
                                    turns?: number;
                                    /** @description この状態が解除される条件。実行側だけが記録する */
                                    release?: string;
                                }[];
                                endEdges: string[];
                            };
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "backups.read";
                        } | {
                            /** @enum {string} */
                            operation: "backups.jobs";
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "backups.list";
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "backups.job";
                            /** Format: uuid */
                            id: string;
                        } | {
                            /** @enum {string} */
                            operation: "backups.configure";
                            configuration: {
                                enabled: boolean;
                                intervalHours: number;
                                retentionDays: number;
                                password: string;
                                repository: string;
                                accessKey: string;
                                secretKey: string;
                                region: string;
                            } | {
                                enabled: boolean;
                                intervalHours: number;
                                retentionDays: number;
                                password: string;
                                /** @enum {string} */
                                repository: "local";
                            };
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "backups.create";
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "backups.restore";
                            snapshot: string;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "monitor.samples";
                            query: {
                                before?: string;
                            };
                        } | {
                            /** @enum {string} */
                            operation: "monitor.notifications";
                            query: {
                                before?: string;
                            };
                        } | {
                            /** @enum {string} */
                            operation: "monitorWebhook.put";
                            /** Format: uri */
                            url: string | null;
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "runtime.read";
                        } | {
                            /** @enum {string} */
                            operation: "runtime.put";
                            configuration: {
                                paused: boolean;
                                /** Format: date-time */
                                worldEditsUntil?: string;
                                concurrency: number | null;
                                sampleIntervalSeconds: number;
                                retentionDays: number;
                                thresholds: {
                                    [key: string]: number;
                                };
                            };
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "jobs.list";
                            query: {
                                /** @enum {string} */
                                kind?: "construction" | "scene" | "join";
                                /** Format: uuid */
                                worldId?: string;
                                /** Format: uuid */
                                userId?: string;
                                /** Format: uuid */
                                before?: string;
                            };
                        } | {
                            /** @enum {string} */
                            operation: "jobs.read";
                            /** @enum {string} */
                            kind: "construction" | "scene" | "join";
                            /** Format: uuid */
                            id: string;
                        } | {
                            /** @enum {string} */
                            operation: "jobs.resume";
                            /** @enum {string} */
                            kind: "construction" | "scene" | "join";
                            /** Format: uuid */
                            id: string;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "playSessions.list";
                            /** Format: uuid */
                            worldId: string;
                        } | {
                            /** @enum {string} */
                            operation: "playSessions.advance";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            sessionId: string;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "costs.read";
                            query: {
                                /** Format: date-time */
                                from: string;
                                /** Format: date-time */
                                to: string;
                                /** @enum {string|null} */
                                provider?: "deepseek" | "gemini" | "openai" | "anthropic" | "openrouter" | "meta" | null;
                                model?: string;
                                /** Format: uuid */
                                worldId?: string | null;
                                /** Format: uuid */
                                userId?: string | null;
                                task?: string | null;
                                /** Format: uuid */
                                responseId?: string;
                                /** Format: uuid */
                                operationId?: string;
                                /** Format: uuid */
                                callId?: string;
                                /** @enum {string} */
                                view: "summary" | "calls" | "timeline" | "groups" | "economics";
                                assumptions?: {
                                    yenPerUsd: number;
                                    monthlyPriceYen: number;
                                    paidShare: number;
                                    feeRate: number;
                                    openaiCreditUsd: number;
                                    lunaReplacementRatio: number;
                                };
                                /**
                                 * @default day
                                 * @enum {string}
                                 */
                                interval?: "hour" | "day" | "month";
                                /** @enum {string} */
                                by?: "user" | "task" | "model";
                                /** @enum {string} */
                                order?: "calls" | "cost";
                                limit?: number;
                                after?: string;
                            };
                        } | {
                            /** @enum {string} */
                            operation: "playUsage.read";
                            query: {
                                /** Format: uuid */
                                worldId: string;
                                /** Format: date-time */
                                from: string;
                                /** Format: date-time */
                                to: string;
                            };
                        } | {
                            /** @enum {string} */
                            operation: "playRequests.read";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            id: string;
                            /**
                             * @description trueなら、発言での登場の照合をappearanceとchecks・missingへ足す。省くと足さない
                             * @enum {boolean}
                             */
                            appearance?: true;
                            /**
                             * @description trueなら、選択式の手当て・置き換えで使い切る品の照合をconsumptionとchecks・missingへ足す。省くと足さない
                             * @enum {boolean}
                             */
                            consumption?: true;
                            /**
                             * @description trueなら、同じ要求の売買の承認・成立・代価・反映先を照合する
                             * @enum {boolean}
                             */
                            trade?: true;
                        } | {
                            /** @enum {string} */
                            operation: "reportTrades.read";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            reportId: string;
                            /**
                             * Format: uuid
                             * @description 取引の申請の要求ID。公開交換では買い手の交換要求ID
                             */
                            tradeId: string;
                        } | {
                            /** @enum {string} */
                            operation: "playActivity.read";
                            query: {
                                /** Format: uuid */
                                worldId: string;
                                /** Format: uuid */
                                actorId: string;
                                /**
                                 * Format: date-time
                                 * @description 秒の小数は3桁（ミリ秒）まで
                                 */
                                from: string;
                                /**
                                 * Format: date-time
                                 * @description 秒の小数は3桁（ミリ秒）まで
                                 */
                                to: string;
                                after?: string;
                            };
                        } | {
                            /** @enum {string} */
                            operation: "playOutcomes.read";
                            query: {
                                /** Format: uuid */
                                worldId: string;
                                /** Format: date-time */
                                from: string;
                                /** Format: date-time */
                                to: string;
                                /**
                                 * @default admin
                                 * @enum {string}
                                 */
                                view?: "admin" | "shared";
                                after?: string;
                            };
                        } | {
                            /** @enum {string} */
                            operation: "reservationPatrol.read";
                            query: {
                                /** Format: uuid */
                                worldId: string;
                                /** Format: date-time */
                                from: string;
                                /** Format: date-time */
                                to: string;
                            };
                        } | {
                            /** @enum {string} */
                            operation: "reservationOutcomes.read";
                            query: {
                                /** @enum {string} */
                                scope: "open";
                                /** Format: uuid */
                                worldId: string;
                                after?: {
                                    /** Format: date-time */
                                    at: string;
                                    /** Format: uuid */
                                    id: string;
                                };
                            } | {
                                /** @enum {string} */
                                scope: "received";
                                /** Format: uuid */
                                worldId: string;
                                /** Format: date-time */
                                from: string;
                                /** Format: date-time */
                                to: string;
                                after?: {
                                    /** Format: date-time */
                                    at: string;
                                    /** Format: uuid */
                                    id: string;
                                };
                            } | {
                                /** @enum {string} */
                                scope: "started";
                                /** Format: uuid */
                                worldId: string;
                                /** Format: date-time */
                                from: string;
                                /** Format: date-time */
                                to: string;
                                after?: {
                                    /** Format: date-time */
                                    at: string;
                                    /** Format: uuid */
                                    id: string;
                                };
                            };
                        } | {
                            /** @enum {string} */
                            operation: "models.read";
                        } | {
                            /** @enum {string} */
                            operation: "models.put";
                            configuration: {
                                default: {
                                    /** @enum {string} */
                                    provider: "deepseek" | "gemini" | "openai" | "anthropic" | "openrouter" | "meta";
                                    model: string;
                                    /** Format: uri */
                                    baseUrl: string;
                                    /** @enum {string} */
                                    api: "chat-completions" | "responses" | "messages";
                                    /** @enum {string} */
                                    effort: "none" | "low" | "medium" | "high" | "xhigh" | "max";
                                    /** @enum {string} */
                                    initialEffort: "none" | "low" | "medium" | "high" | "xhigh" | "max";
                                    contextTokens: number;
                                    maxOutputTokens: number;
                                    inputUsdPerMillion: number;
                                    cachedInputUsdPerMillion: number;
                                    cacheWrite5mUsdPerMillion?: number;
                                    cacheWrite1hUsdPerMillion?: number;
                                    cacheWrite30mUsdPerMillion?: number;
                                    cacheWrite12hUsdPerMillion?: number;
                                    cacheStorageUsdPerMillionTokenHour?: number;
                                    outputUsdPerMillion: number;
                                    /** Format: date */
                                    pricingDate: string;
                                };
                                resolution: {
                                    /** @enum {string} */
                                    provider: "deepseek" | "gemini" | "openai" | "anthropic" | "openrouter" | "meta";
                                    model: string;
                                    /** Format: uri */
                                    baseUrl: string;
                                    /** @enum {string} */
                                    api: "chat-completions" | "responses" | "messages";
                                    /** @enum {string} */
                                    effort: "none" | "low" | "medium" | "high" | "xhigh" | "max";
                                    /** @enum {string} */
                                    initialEffort: "none" | "low" | "medium" | "high" | "xhigh" | "max";
                                    contextTokens: number;
                                    maxOutputTokens: number;
                                    inputUsdPerMillion: number;
                                    cachedInputUsdPerMillion: number;
                                    cacheWrite5mUsdPerMillion?: number;
                                    cacheWrite1hUsdPerMillion?: number;
                                    cacheWrite30mUsdPerMillion?: number;
                                    cacheWrite12hUsdPerMillion?: number;
                                    cacheStorageUsdPerMillionTokenHour?: number;
                                    outputUsdPerMillion: number;
                                    /** Format: date */
                                    pricingDate: string;
                                };
                                /** @enum {string} */
                                judgment: "separate" | "combined";
                                fallbacks?: {
                                    npcFallbacks?: {
                                        /** @enum {string} */
                                        provider: "deepseek" | "gemini" | "openai" | "anthropic" | "openrouter" | "meta";
                                        model: string;
                                        /** Format: uri */
                                        baseUrl: string;
                                        /** @enum {string} */
                                        api: "chat-completions" | "responses" | "messages";
                                        /** @enum {string} */
                                        effort: "none" | "low" | "medium" | "high" | "xhigh" | "max";
                                        /** @enum {string} */
                                        initialEffort: "none" | "low" | "medium" | "high" | "xhigh" | "max";
                                        contextTokens: number;
                                        maxOutputTokens: number;
                                        inputUsdPerMillion: number;
                                        cachedInputUsdPerMillion: number;
                                        cacheWrite5mUsdPerMillion?: number;
                                        cacheWrite1hUsdPerMillion?: number;
                                        cacheWrite30mUsdPerMillion?: number;
                                        cacheWrite12hUsdPerMillion?: number;
                                        cacheStorageUsdPerMillionTokenHour?: number;
                                        outputUsdPerMillion: number;
                                        /** Format: date */
                                        pricingDate: string;
                                    }[];
                                    diceFallbacks?: {
                                        /** @enum {string} */
                                        provider: "deepseek" | "gemini" | "openai" | "anthropic" | "openrouter" | "meta";
                                        model: string;
                                        /** Format: uri */
                                        baseUrl: string;
                                        /** @enum {string} */
                                        api: "chat-completions" | "responses" | "messages";
                                        /** @enum {string} */
                                        effort: "none" | "low" | "medium" | "high" | "xhigh" | "max";
                                        /** @enum {string} */
                                        initialEffort: "none" | "low" | "medium" | "high" | "xhigh" | "max";
                                        contextTokens: number;
                                        maxOutputTokens: number;
                                        inputUsdPerMillion: number;
                                        cachedInputUsdPerMillion: number;
                                        cacheWrite5mUsdPerMillion?: number;
                                        cacheWrite1hUsdPerMillion?: number;
                                        cacheWrite30mUsdPerMillion?: number;
                                        cacheWrite12hUsdPerMillion?: number;
                                        cacheStorageUsdPerMillionTokenHour?: number;
                                        outputUsdPerMillion: number;
                                        /** Format: date */
                                        pricingDate: string;
                                    }[];
                                    monthlyCreditsUsd?: {
                                        [key: string]: number;
                                    };
                                };
                            };
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "credentials.put";
                            /** @enum {string} */
                            provider: "deepseek" | "gemini" | "openai" | "anthropic" | "openrouter" | "meta";
                            value: string;
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "worldBudgets.read";
                            /** Format: uuid */
                            worldId: string;
                        } | {
                            /** @enum {string} */
                            operation: "worldBudgets.put";
                            /** Format: uuid */
                            worldId: string;
                            budgetUsd: number;
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "responseLimits.read";
                        } | {
                            /** @enum {string} */
                            operation: "playPolicy.read";
                        } | {
                            /** @enum {string} */
                            operation: "commerceDisclosure.read";
                        } | {
                            /** @enum {string} */
                            operation: "commerceDisclosure.put";
                            configuration: {
                                /** @description サービス名 */
                                serviceName: string;
                                /** @description 販売事業者 */
                                seller: string;
                                /** @description 運営統括責任者 */
                                manager: string;
                                /**
                                 * Format: email
                                 * @description 問い合わせメール
                                 */
                                email: string;
                                /** @description 所在地 */
                                address: string | null;
                                /** @description 電話番号 */
                                phone: string | null;
                                /** @description 提供内容・無料枠と有料枠の違い */
                                offering: string;
                                /** @description 月額プラン */
                                plans: {
                                    /** @description 月額料金（円・税込） */
                                    monthlyPriceYen: number;
                                    /** @description 1日あたりのSP */
                                    paidDailySp: number;
                                    /**
                                     * @description 1口で適用できるプレイヤー数
                                     * @default 1
                                     */
                                    playersPerUnit?: number;
                                }[];
                                /** @description 無料参加の1日あたりのSP */
                                freeDailySp: number;
                                /** @description 料金以外に必要な費用 */
                                additionalCosts: string;
                                /** @description 支払い方法 */
                                paymentMethods: string;
                                /** @description 支払い時期 */
                                paymentTiming: string;
                                /** @description 利用開始時期・加入当日のSP */
                                serviceStart: string;
                                /** @description 解約 */
                                cancellation: string;
                                /** @description 返金 */
                                refunds: string;
                                /** @description 参加条件・動作環境 */
                                requirements: string;
                                /** @description 決済用の短文（加入当日のSPと解約期限を含む） */
                                checkoutTerms?: {
                                    /** @description 支払い方法 */
                                    paymentMethods: string;
                                    /** @description 支払い時期 */
                                    paymentTiming: string;
                                    /** @description 利用開始時期・加入当日のSP */
                                    serviceStart: string;
                                    /** @description 解約 */
                                    cancellation: string;
                                    /** @description 返金 */
                                    refunds: string;
                                };
                                /** @description 募集期限・販売数量 */
                                offerPeriod: string | null;
                            };
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "commerceDisclosure.publish";
                            disclosed: boolean;
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "billing.read";
                        } | {
                            /** @enum {string} */
                            operation: "billing.stop";
                            expireOpen: boolean;
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "billing.put";
                            acceptingPlans: boolean;
                            billedWorldIds: string[];
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "reportPolicy.read";
                        } | {
                            /** @enum {string} */
                            operation: "reportPolicy.put";
                            dailyLimit: number;
                            turnsPerReport: number;
                            maxCharacters: number;
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "reports.list";
                            /** Format: uuid */
                            worldId: string;
                            /** @description Issue番号または運営者の決定を記録した報告が対応済み */
                            handled?: boolean;
                            /** Format: uuid */
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "reports.put";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            reportId: string;
                            issueNumber?: number;
                            decision?: string;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "stories.list";
                            /** Format: date */
                            since?: string;
                            /** Format: date */
                            until?: string;
                            /** Format: uuid */
                            worldId?: string;
                            author?: string;
                            player?: string;
                            title?: string;
                            /** @enum {string} */
                            bookmarked?: "1";
                            /** @enum {string} */
                            sort?: "updated" | "newest" | "oldest" | "player" | "author" | "title";
                            /** Format: uuid */
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "stories.read";
                            /** Format: uuid */
                            storyId: string;
                            /** Format: date */
                            since?: string;
                            /** Format: date */
                            until?: string;
                            /** @enum {string} */
                            sort?: "number" | "newest" | "oldest";
                            after?: string;
                            episode?: string;
                        } | {
                            /** @enum {string} */
                            operation: "stories.stats";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: date */
                            since?: string;
                            /** Format: date */
                            until?: string;
                        } | {
                            /** @enum {string} */
                            operation: "boards.list";
                            /** Format: uuid */
                            worldId: string;
                            /**
                             * Format: uuid
                             * @description 省くと、世界のすべての場所
                             */
                            placeId?: string;
                            /** Format: uuid */
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "boards.edit";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            postId: string;
                            text: string;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "boards.remove";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            postId: string;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "offers.close";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            offerId: string;
                            /** Format: uuid */
                            sellerId: string;
                            /**
                             * @description inspection=点検で見つけた、report=報告を受けた
                             * @enum {string}
                             */
                            reason: "inspection" | "report";
                        } | {
                            /** @enum {string} */
                            operation: "offers.reopen";
                            /** Format: uuid */
                            worldId: string;
                            /**
                             * Format: uuid
                             * @description offers.close の requestId
                             */
                            closeRequestId: string;
                            /**
                             * @description mistake=対象を誤った、reconsidered=判断を改めた
                             * @enum {string}
                             */
                            reason: "mistake" | "reconsidered";
                        } | {
                            /** @enum {string} */
                            operation: "activity.read";
                            /** Format: uuid */
                            worldId: string;
                            days: string[];
                        } | {
                            /** @enum {string} */
                            operation: "blueprints.create";
                            /** Format: uuid */
                            worldId: string;
                            template: {
                                /** @enum {string} */
                                mode: "build" | "open" | "build-and-open" | "craft";
                                name: string;
                                version: number;
                                /** Format: uuid */
                                authorId: string;
                                /** @description 製作した物を保管先として設置する。受け取り枠は設置後に管理者が base-configure で決める */
                                installation?: {
                                    relocatable: boolean;
                                };
                                /** @description プレイヤーに示す使い方と、完成後にできること */
                                instructions: string;
                                /** @description 建築・製作に必要な消費材と道具。開店のみの場合は省く */
                                materials?: {
                                    label: string;
                                    count: number;
                                    /** @enum {string} */
                                    usage: "consume" | "tool";
                                }[];
                                /** @description 原案者と一緒に下書きを試せる人物 */
                                testerIds?: string[];
                            };
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "blueprints.publish";
                            /** Format: uuid */
                            worldId: string;
                            template: {
                                /** @enum {string} */
                                mode: "build" | "open" | "build-and-open" | "craft";
                                name: string;
                                version: number;
                                /** Format: uuid */
                                authorId: string;
                            } | {
                                /** Format: uuid */
                                templateId: string;
                            };
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "notices.send";
                            /** Format: uuid */
                            worldId: string;
                            text: string;
                            /** @description 宛先の人物。省くと、サーバー担当のNPCを除く、操作中の人物全員 */
                            actorIds?: string[];
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "npcs.promotions";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "npcs.decidePromotion";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            promotionId: string;
                            approve: boolean;
                            /** @description 承認時に申請時の補足案を差し替える場合に指定する */
                            profile?: {
                                /** @description 確定した公開情報として人物像に加える文の案 */
                                additions?: {
                                    text: string;
                                    /** @description 出現時の説明、本人の行動、観測した結果に含まれる根拠の原文 */
                                    basis: string;
                                }[];
                                /** @description 本人が使える技能と適用範囲の案 */
                                skills?: {
                                    text: string;
                                    /** @description 出現時の説明、本人の行動、観測した結果に含まれる根拠の原文 */
                                    basis: string;
                                }[];
                            };
                            /**
                             * Format: uuid
                             * @description 昇格後の所在。省くと承認時の所在。今の同席者と別の場所なら、セッションを分ける
                             */
                            placeId?: string;
                            /**
                             * Format: uuid
                             * @description 昇格後のホーム。省くと昇格後の所在
                             */
                            homeId?: string;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "npcs.requestPromotion";
                            /** Format: uuid */
                            worldId: string;
                            /**
                             * Format: uuid
                             * @description 出現個体が現れた申請のID。npcs.promotions と同じ
                             */
                            sourceRequestId: string;
                            npcIndex: number;
                            description: string;
                            profile?: {
                                /** @description 確定した公開情報として人物像に加える文の案 */
                                additions?: {
                                    text: string;
                                    /** @description 出現時の説明、本人の行動、観測した結果に含まれる根拠の原文 */
                                    basis: string;
                                }[];
                                /** @description 本人が使える技能と適用範囲の案 */
                                skills?: {
                                    text: string;
                                    /** @description 出現時の説明、本人の行動、観測した結果に含まれる根拠の原文 */
                                    basis: string;
                                }[];
                            };
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "npcs.moveInstant";
                            /** Format: uuid */
                            worldId: string;
                            /**
                             * Format: uuid
                             * @description 場面にいる出現個体
                             */
                            actorId: string;
                            /** Format: uuid */
                            placeId: string;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "npcs.read";
                            /** Format: uuid */
                            worldId: string;
                        } | {
                            /** @enum {string} */
                            operation: "npcs.tasks.list";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            actorId?: string;
                            /** Format: uuid */
                            taskId?: string;
                            /** @enum {string} */
                            kind?: "work" | "procurement" | "consultation" | "instruction";
                            /** @enum {string} */
                            state?: "ready" | "waiting" | "completed" | "cancelled";
                            /** Format: uuid */
                            after?: string;
                            stepsBefore?: {
                                /** Format: date-time */
                                at: string;
                                /** Format: uuid */
                                id: string;
                            };
                        } | {
                            /** @enum {string} */
                            operation: "npcs.tasks.put";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            actorId: string;
                            command: {
                                /** @enum {string} */
                                action: "instruct";
                                purpose: string;
                                terms?: string;
                                completion: string;
                                proof?: {
                                    /** @enum {string} */
                                    kind: "item";
                                    /** Format: uuid */
                                    toId: string;
                                    label: string;
                                    count?: number;
                                } | {
                                    /** @enum {string} */
                                    kind: "report";
                                    /** Format: uuid */
                                    toId: string;
                                };
                                /** Format: uuid */
                                counterpartId?: string;
                                /** Format: uuid */
                                parentId?: string;
                                /** @description 決めた時刻まで後回しにする。作業日などその時刻より前には実施できない場合はscheduled:true。通常の時刻待ちは相手との接触でも再開する。 */
                                wait?: {
                                    /** @enum {string} */
                                    kind: "time";
                                    /** Format: date-time */
                                    at: string;
                                    /** @enum {boolean} */
                                    scheduled?: true;
                                };
                                /** @description この用件を、同席者がいなくなった後に進める手順。上から順に1つずつ実行される。同席者のいない間は判断の機会がなく、ここに書いた手順だけが進む。planがnullの用件は、同席者のいない間は進まない。書き直すと最初の手順からやり直す。 */
                                plan?: ({
                                    /** @enum {string} */
                                    do: "make";
                                    outcome: {
                                        /** @enum {string} */
                                        kind: "item" | "state";
                                        text: string;
                                        count?: number;
                                    };
                                    /** @default [] */
                                    needs?: {
                                        label: string;
                                        count: number;
                                    }[];
                                    minutes: number;
                                } | {
                                    /** @enum {string} */
                                    do: "give";
                                    to: string;
                                    label: string;
                                    count: number;
                                    price?: {
                                        label: string;
                                        count: number;
                                    };
                                    text: string;
                                } | {
                                    /** @enum {string} */
                                    do: "offer";
                                    label: string;
                                    count: number;
                                    price: {
                                        label: string;
                                        count: number;
                                    };
                                    text: string;
                                } | {
                                    /** @enum {string} */
                                    do: "tell";
                                    to: string;
                                    text: string;
                                } | {
                                    /** @enum {string} */
                                    do: "go";
                                    place: string;
                                } | {
                                    /** @enum {string} */
                                    do: "use";
                                    label: string;
                                })[];
                            } | {
                                /** @enum {string} */
                                action: "restore";
                                purpose: string;
                                terms?: string;
                                completion: string;
                                proof?: {
                                    /** @enum {string} */
                                    kind: "item";
                                    /** Format: uuid */
                                    toId: string;
                                    label: string;
                                    count?: number;
                                } | {
                                    /** @enum {string} */
                                    kind: "report";
                                    /** Format: uuid */
                                    toId: string;
                                };
                                /** Format: uuid */
                                counterpartId?: string;
                                /** Format: uuid */
                                parentId?: string;
                                wait: {
                                    /** @enum {string} */
                                    kind: "visit" | "reply" | "receipt" | "task";
                                    /** Format: uuid */
                                    id: string;
                                };
                                existing?: {
                                    /** Format: uuid */
                                    taskId: string;
                                    expectedVersion: number;
                                };
                            } | {
                                /** @enum {string} */
                                action: "progress";
                                /** Format: uuid */
                                taskId: string;
                                expectedVersion: number;
                                note: string;
                                /** @enum {string} */
                                state: "ready" | "waiting" | "completed" | "cancelled";
                                /** @description 決めた時刻まで後回しにする。作業日などその時刻より前には実施できない場合はscheduled:true。通常の時刻待ちは相手との接触でも再開する。 */
                                wait?: {
                                    /** @enum {string} */
                                    kind: "time";
                                    /** Format: date-time */
                                    at: string;
                                    /** @enum {boolean} */
                                    scheduled?: true;
                                };
                                /** @description この用件を、同席者がいなくなった後に進める手順。上から順に1つずつ実行される。同席者のいない間は判断の機会がなく、ここに書いた手順だけが進む。planがnullの用件は、同席者のいない間は進まない。書き直すと最初の手順からやり直す。 */
                                plan?: ({
                                    /** @enum {string} */
                                    do: "make";
                                    outcome: {
                                        /** @enum {string} */
                                        kind: "item" | "state";
                                        text: string;
                                        count?: number;
                                    };
                                    /** @default [] */
                                    needs?: {
                                        label: string;
                                        count: number;
                                    }[];
                                    minutes: number;
                                } | {
                                    /** @enum {string} */
                                    do: "give";
                                    to: string;
                                    label: string;
                                    count: number;
                                    price?: {
                                        label: string;
                                        count: number;
                                    };
                                    text: string;
                                } | {
                                    /** @enum {string} */
                                    do: "offer";
                                    label: string;
                                    count: number;
                                    price: {
                                        label: string;
                                        count: number;
                                    };
                                    text: string;
                                } | {
                                    /** @enum {string} */
                                    do: "tell";
                                    to: string;
                                    text: string;
                                } | {
                                    /** @enum {string} */
                                    do: "go";
                                    place: string;
                                } | {
                                    /** @enum {string} */
                                    do: "use";
                                    label: string;
                                })[];
                                /** Format: uuid */
                                managementRequestId?: string;
                            } | {
                                /** @enum {string} */
                                action: "reconcile";
                                /** Format: uuid */
                                taskId: string;
                                expectedVersion: number;
                                /** @enum {string} */
                                state: "completed" | "cancelled";
                                note: string;
                                source: string;
                            };
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "npcs.memory.read";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            actorId: string;
                            query: {
                                /** Format: uuid */
                                id?: string;
                                version?: number;
                                book?: string;
                                label?: string;
                                /** Format: uuid */
                                referenceId?: string;
                                /** Format: uuid */
                                after?: string;
                            };
                        } | {
                            /** @enum {string} */
                            operation: "npcs.memory.put";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            actorId: string;
                            entry: {
                                book: string;
                                label: string;
                                text: string;
                                fields?: {
                                    [key: string]: string;
                                };
                                references?: string[];
                                links?: string[];
                                /** Format: uuid */
                                id?: string;
                                expectedVersion?: number;
                            };
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "npcs.guidelines.read";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            actorId: string;
                        } | {
                            /** @enum {string} */
                            operation: "npcs.guidelines.put";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            actorId: string;
                            guidelines: {
                                when: string;
                                consider: string;
                            }[];
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "promotionPolicy.read";
                            /** Format: uuid */
                            worldId: string;
                        } | {
                            /** @enum {string} */
                            operation: "promotionPolicy.put";
                            /** Format: uuid */
                            worldId: string;
                            /** @description 明確に合致すれば承認する条件。空欄で手動判断のみ */
                            condition: string;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "creationPolicy.read";
                            /** Format: uuid */
                            worldId: string;
                            /**
                             * Format: uuid
                             * @description 公開中の法則の次のページ。extensions.next を指定する
                             */
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "creationPolicy.put";
                            /** Format: uuid */
                            worldId: string;
                            /** @description 世界の法則。省略時は現在の内容を維持する */
                            laws?: {
                                /**
                                 * @description 世界の判定の基本値への補正
                                 * @default 0
                                 */
                                baseAdjustment?: number;
                                /**
                                 * @description 拡張の公開を許可する行動
                                 * @default []
                                 */
                                scopes?: ("generate" | "learn" | "increase-count" | "state" | "explore" | "oppose" | "seize" | "demand" | "change")[];
                                /**
                                 * @description 拡張の補正の絶対値の上限
                                 * @default 0
                                 */
                                maxAdjustment?: number;
                                /**
                                 * @description 拡張が認められる1案の成果数の上限
                                 * @default 0
                                 */
                                maxOutput?: number;
                            };
                            /** @description 承認は同じ世界のreportIdとscope、または運営者のlawを指定。改訂は現在のlawIdとrevisionを添える。無効化はlawId、revision、disable:trueを指定する */
                            extension?: {
                                /** Format: uuid */
                                reportId: string;
                                /** @enum {string} */
                                scope: "generate" | "learn" | "increase-count" | "state" | "explore" | "oppose" | "seize" | "demand" | "change";
                                /** Format: uuid */
                                lawId?: string;
                                /** Format: uuid */
                                revision?: string;
                            } | {
                                law: {
                                    name: string;
                                    /** @enum {string} */
                                    scope: "generate" | "learn" | "increase-count" | "state" | "explore" | "oppose" | "seize" | "demand" | "change";
                                    /** @description この仕組みが使える条件。Jevが今回の手順と根拠を照合する */
                                    condition: string;
                                    /** @description この条件で認める成果や変化の範囲 */
                                    outcome: string;
                                    /** @description 成功上限に加える補正。基礎法則で出目の範囲に収める */
                                    adjustment: number;
                                    /** @description 1案で認める成果数 */
                                    maxOutput: number;
                                    requireSkill?: boolean;
                                    requireMaterial?: boolean;
                                    /** @description 申請に必要な最小所要時間（実時間の分） */
                                    minMinutes?: number;
                                    /** @description changeの法則を、SPを使わず抽選もせずに使えるようにする。条件の照合もしない。運営者が定義全体を渡すときだけ指定でき、requireSkill・requireMaterialとは併用できない（ADR-227） */
                                    free?: boolean;
                                    /** @description changeの法則を使える場所のID。省くとどこでも使える */
                                    places?: string[];
                                    /** @description changeの法則を使う本人が、相手や行き先を選ぶ枠 */
                                    slots?: {
                                        name: string;
                                        /** @description 選ぶときに本人へ示す見出し */
                                        label: string;
                                        /** @description 選べる相手。存在のIDか、actor（本人）・people（同席者）・items（手持ちの品）・skills（本人の技能）・states（本人の状態）・nearby（その場の物）。今いる場所は候補に出ない。前の枠を$枠の名前で1つだけ書くと、その枠で選んだ物と対になる物（同じ人が最初に得た、同じ名前の、別の場所に置かれた物）を選ぶ */
                                        from: (string | ("actor" | "people" | "items" | "skills" | "states" | "nearby"))[];
                                        /** @description この語を名前に含む相手だけを選べるようにする */
                                        nameIncludes?: string;
                                    }[];
                                    /** @description changeの法則を使うと起きる変化。操作のlocate・create・move・learn・update・consumeと、{type:"state",targetId,text,minutes?}、{type:"end",stateId}で書く。IDの代わりに、本人を$actor、使った場所を$here、選ばせる相手を$枠の名前、対になる物を選ぶ枠ではその物のある場所を$枠の名前.placeで書ける */
                                    effects?: {
                                        [key: string]: unknown;
                                    }[];
                                };
                                /** Format: uuid */
                                lawId?: string;
                                /** Format: uuid */
                                revision?: string;
                            } | {
                                /** @enum {boolean} */
                                disable: true;
                                /** Format: uuid */
                                lawId: string;
                                /** Format: uuid */
                                revision: string;
                            };
                            /** @description 世界の判定で振るダイス。既定は3d6。省略すると現在の設定を保つ */
                            dice?: {
                                /** @description 振るダイスの個数 */
                                count: number;
                                /** @description ダイス1個の面数 */
                                sides: number;
                            };
                            /** @description 新規作成のダイス基準。空欄で既定、省略で現状維持 */
                            criteria?: string;
                            /** @description 探索の判定基準と拒否条件。空欄で既定、省略で現状維持 */
                            exploreCriteria?: string;
                            /** @description 技能の習得・発展・統合の成功範囲と、ダイスを振る前にエラーを返す条件。空欄で既定、省略で現状維持 */
                            skillCriteria?: string;
                            /** @description 失敗時のファンブルをGMが設定するときの基準。空欄で既定の基準。省略すると現在の設定を保つ */
                            fumbleCriteria?: string;
                            /** @description 基準の文をプレイヤーのstatusに表示する。省略すると現在の設定を保つ。初期値は非表示 */
                            shown?: boolean;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "npcs.put";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            actorId: string;
                            /** @enum {string|null} */
                            controller: "bot" | "server" | null;
                            /** Format: uuid */
                            userId?: string;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "playPolicy.put";
                            turnCalls: number;
                            receiptTimeoutSeconds: number;
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "responseLimits.put";
                            calls: number;
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "modelLimits.read";
                            name: string;
                        } | {
                            /** @enum {string} */
                            operation: "modelLimits.put";
                            name: string;
                            limits: {
                                concurrency?: number;
                                requestsPerMinute?: number;
                                tokensPerMinute?: number;
                            } | null;
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "worlds.join";
                            /** Format: uuid */
                            worldId: string;
                            name?: string;
                            /** Format: uuid */
                            presetId?: string;
                            presetVersion?: number;
                            character?: string;
                            /** @description この人物をリスポーンなしで作成する。省略すると世界の設定に従う */
                            disableRespawn?: boolean;
                        } | {
                            /** @enum {string} */
                            operation: "worlds.resumeJoin";
                            /** Format: uuid */
                            joinId: string;
                        } | {
                            /** @enum {string} */
                            operation: "worlds.disableActorRespawn";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            actorId: string;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "worlds.grantDailySp";
                            /** Format: uuid */
                            worldId: string;
                            /** Format: uuid */
                            actorId: string;
                            /** @description 補う日次SP。今の回復期間（次の回復時刻まで）の残量に足し、上限を超えてもよい */
                            amount: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "worlds.configure";
                            /** Format: uuid */
                            worldId: string;
                            /** @description 一般アカウントがこの世界で所持できる無料プレイヤー数。既定は1。省略すると現在の設定を保つ */
                            freePlayerLimit?: number;
                            /** @description この世界のアカウントごとの日次SP上限。既定は100。省略すると現在の設定を保つ */
                            dailySpLimit?: number;
                            /** @description この世界の日次SPが上限まで回復する日本時間の時刻（HH:MM）。既定は09:00。変えると、その時点で全員の日次SPが上限まで回復する。省略すると現在の設定を保つ */
                            dailySpResetTime?: string;
                            /** @description 所持・保管枠の制限を有効にする */
                            inventoryCapacity?: boolean;
                            inventoryLimits?: {
                                /** @description 人物の手持ち枠 */
                                carrySlots?: number;
                                /** @description 保管庫の標準枠 */
                                storageSlots?: number;
                                /** @description バンドルに収められる通常枠の合計。既定は15 */
                                bundleSlots?: number;
                                /** @description 人物が同時に身に付けられる品の数。既定は6 */
                                attachSlots?: number;
                                /** @description 身に付けた品1つが手持ち枠に足せる枠数の上限。既定は15 */
                                attachCarrySlots?: number;
                                /** @description 物品の1枠あたりの標準個数 */
                                unitsPerSlot?: number;
                                /** @description 人物の技能枠。既定は50。手持ち枠の有効・無効にかかわらず適用する */
                                skillSlots?: number;
                            };
                            title: string;
                            description: string;
                            playerSettings?: string;
                            published: boolean;
                            accepting: boolean;
                            /** @description 招待待ちを受け付けるGoogleフォームの回答用URL（https://docs.google.com/forms/d/e/…/viewform。末尾の?以降は付けない）。公開中の世界に設定すると、ログインしていない人も開ける案内ページに、世界の名称・説明とフォームへのリンクを出す。nullで受付を止め、省略すると現在の設定を保つ */
                            waitlistUrl?: string | null;
                            /** @description いま出会えるフレンドと居場所の一覧（players）を参加者へ提供する。省略すると現在の設定を保つ */
                            playerList?: boolean;
                            /** @description 検索で出現した個体が同じ場所に同時に同席できる数を、発生用ノードの発生数（maxCount、旧形式はcount）の何倍までにするか。既定は2。省略すると現在の設定を保つ */
                            instantNpcMultiplier?: number;
                            /** @description 参加する人物が最初から手に持つ系列つきの物品。設定後に始まる参加から適用する。省略すると現在の設定を保つ */
                            startingItems?: {
                                /** @description 物品の呼称 */
                                label: string;
                                /** @description 個数 */
                                count: number;
                                /**
                                 * Format: uuid
                                 * @description 物品の系列ID
                                 */
                                seriesId: string;
                                /** @description 1枠あたりの個数。省くと世界の標準、unlimitedなら何個でも1枠 */
                                unitsPerSlot?: number | "unlimited";
                            }[];
                            /** @description 人物の欲求の定義。手番ごとにカウンタが減り、世界のダイスで状態が発生する。空配列で解除し、省略すると現在の設定を保つ */
                            needs?: {
                                /**
                                 * Format: uuid
                                 * @description 欲求のID。物品の効果と状態の印が参照する
                                 */
                                id: string;
                                /** @description 欲求の呼称 */
                                label: string;
                                /** @description 発生したときに本人へ残る状態の本文 */
                                text: string;
                                /** @description カウンタの最大値（手番数） */
                                turns: number;
                                /** @description カウンタが残っている間の、発生の上限 */
                                through: number;
                                /** @description カウンタが0になった後の、発生の上限 */
                                throughAtZero: number;
                                /**
                                 * @description 出現個体と召喚個体に、現れた時点で状態を付ける上限
                                 * @default 0
                                 */
                                instantThrough?: number;
                            }[];
                            /** @description プレイヤーとユニークNPCを対抗行動の死亡判定の対象にする。既定は有効。省略すると現在の設定を保つ */
                            deathJudgment?: boolean;
                            /**
                             * @description 新規世界の既定はpve。pvpではプレイヤー間の対抗行動と非戦闘地域を有効にする。省略すると現在の設定を保つ
                             * @enum {string}
                             */
                            combatMode?: "pve" | "pvp";
                            /** @description 死亡した人物を復帰させる。既定は有効。無効なら死亡後はその人物で操作できない。省略すると現在の設定を保つ */
                            respawnEnabled?: boolean;
                            /** @description 人物の死亡を判定するGMへ渡す、この世界の条件文。空なら行動と結果だけから判定する。省略すると現在の設定を保つ */
                            deathCriteria?: string;
                            /**
                             * Format: uuid
                             * @description Homeが未設定の人物の復帰先。nullなら本人の最初の所在地へ移す。省略すると現在の設定を保つ
                             */
                            deathPlaceId?: string | null;
                            /** @description 非戦闘にする場所の系統名。世界内の特定の範囲ごとに指定する。空配列で解除し、省略すると現在の設定を保つ */
                            nonCombatPlaceSeries?: string[];
                            /** @description 非戦闘地域。範囲の場所IDと、古い地理記録を補う場所IDを指定する。両方の内部にあたる part-of の子にも適用する。空配列で解除し、省略すると現在の設定を保つ */
                            nonCombatAreas?: {
                                /** Format: uuid */
                                rootId: string;
                                memberPlaceIds: string[];
                            }[];
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "presets.put";
                            /** Format: uuid */
                            presetId: string;
                            title: string;
                            description: string;
                            settings: string;
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "presets.list";
                            /** Format: uuid */
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "environments.put";
                            /** @description 環境のプリセットの名前 */
                            name: string;
                            environment: {
                                /** @description 地形・足場・資源など、変わらないことを書く文 */
                                summary: string;
                                axes: {
                                    /** @description パターンを選び直す間隔（分） */
                                    minutes: number;
                                    patterns: {
                                        /** @description 天候・気温・明るさなどを書く文 */
                                        text: string;
                                        /** @description 選ばれやすさ。省くと1 */
                                        weight?: number;
                                        /** @description このパターンを選べる時刻（Asia/Tokyo）。fromの時からuntilの時の前まで。日付をまたいでよい。省くといつでも選べる */
                                        hours?: {
                                            from: number;
                                            until: number;
                                        };
                                    }[];
                                }[];
                            };
                            /** @description 新しい名前なら0、直すなら一覧で読んだ版 */
                            expectedVersion: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "environments.list";
                            /** @description 前のページの最後の名前 */
                            after?: string;
                        } | {
                            /** @enum {string} */
                            operation: "worlds.environment";
                            /** Format: uuid */
                            worldId: string;
                            /** @description 環境を適用する場所の系統の名前 */
                            series: string[];
                            /** @description 適用する環境のプリセットの名前。nullで解除する */
                            environment: string | null;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "account.claim";
                            version: string;
                        } | {
                            /** @enum {string} */
                            operation: "account.register";
                            invitation?: string;
                        } | {
                            /** @enum {string} */
                            operation: "settings.read";
                        } | {
                            /** @enum {string} */
                            operation: "settings.invites";
                            enabled: boolean;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "users.list";
                            /** Format: uuid */
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "users.role";
                            /** Format: uuid */
                            userId: string;
                            /** @enum {string} */
                            role: "admin" | "user";
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "users.ban";
                            /** Format: uuid */
                            userId: string;
                            banned: boolean;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "invites.create";
                            /** Format: uuid */
                            worldId?: string;
                            /** Format: date-time */
                            expiresAt: string;
                            maxUses: number;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "invites.list";
                            /** Format: uuid */
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "invites.uses";
                            /** Format: uuid */
                            inviteId: string;
                            /** Format: uuid */
                            before?: string;
                        } | {
                            /** @enum {string} */
                            operation: "invites.revoke";
                            /** Format: uuid */
                            inviteId: string;
                            reason: string;
                        } | {
                            /** @enum {string} */
                            operation: "audit.list";
                            before?: string;
                        };
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            result: ({
                                manifest: {
                                    id: string;
                                    /** @enum {string} */
                                    recordVersion: "inspection-record-v1" | "inspection-record-v2" | "inspection-record-v3";
                                    /** Format: date-time */
                                    capturedAt: string;
                                    selection: {
                                        /** Format: uuid */
                                        worldId: string;
                                        /** Format: uuid */
                                        userId: string | null;
                                        /** Format: uuid */
                                        actorId: string;
                                        /** Format: uuid */
                                        endSceneId: string;
                                        n: number;
                                        /**
                                         * @default presentation-v3
                                         * @enum {string}
                                         */
                                        metricVersion: "presentation-v1" | "presentation-v2" | "presentation-v3";
                                        /**
                                         * @default {
                                         *       "version": "unit-v1",
                                         *       "values": {
                                         *         "node": 1,
                                         *         "edge": 1,
                                         *         "aspect": 1,
                                         *         "update": 1
                                         *       },
                                         *       "rationale": "全区分1の未校正の基準値。満足度や意味的重要度を表さない。"
                                         *     }
                                         */
                                        weights: {
                                            version: string;
                                            values: {
                                                node: number;
                                                edge: number;
                                                aspect: number;
                                                update: number;
                                            };
                                            rationale: string;
                                        };
                                        /** @default 0 */
                                        lowThreshold: number;
                                    };
                                    requestedScenes: number;
                                    actualScenes: number;
                                    declaredContext?: {
                                        character: {
                                            /** Format: uuid */
                                            presetId: string | null;
                                            version: number | null;
                                            settings: string;
                                            registrationAt: number;
                                        } | null;
                                        preparations: {
                                            /** Format: uuid */
                                            sceneId: string;
                                            purpose: string | null;
                                            /** Format: date-time */
                                            createdAt: string;
                                        }[];
                                        /** @enum {string} */
                                        timeBasis: "world-clock-is-not-character-history";
                                    };
                                    priorMissingScenes: string[];
                                    /**
                                     * @default missing
                                     * @enum {string}
                                     */
                                    initialRecording: "recorded" | "missing";
                                    sceneOrder: {
                                        /** Format: uuid */
                                        id: string;
                                        revision: string;
                                        state: string;
                                    }[];
                                };
                                measurement: {
                                    manifestId: string;
                                    metricVersion: string;
                                    weights: {
                                        version: string;
                                        values: {
                                            node: number;
                                            edge: number;
                                            aspect: number;
                                            update: number;
                                        };
                                        rationale: string;
                                    };
                                    requestedScenes: number;
                                    actualScenes: number;
                                    /** @default true */
                                    initialMissing: boolean;
                                    /** @enum {string} */
                                    status: "complete" | "partial";
                                    total: {
                                        counts: {
                                            node: number;
                                            edge: number;
                                            aspect: number;
                                            update: number;
                                        };
                                        origins: {
                                            reference: number;
                                            generated: number;
                                        };
                                        observedValue: number;
                                        value: number | null;
                                        coverage: {
                                            presentations: number;
                                            mapped: number;
                                            ratio: number | null;
                                            /** @enum {string} */
                                            adequacy?: "unreviewed";
                                        };
                                        missing: string[];
                                        calls: number;
                                        calculatedNanoUsd: string | null;
                                        knownNanoUsd: string;
                                        costMissing: boolean;
                                        modelCallMs: number | null;
                                        responseWaitMs: number | null;
                                        perUsd: number | null;
                                        perWaitSecond: number | null;
                                        inputCount: number;
                                        perInput: number | null;
                                    };
                                    missingScenes: string[];
                                    priorMissingScenes: string[];
                                    lowRuns: {
                                        inputIds: string[];
                                        length: number;
                                    }[];
                                    longestLowRun: number;
                                    limitations: string[];
                                };
                                items: {
                                    id: string;
                                    /** @enum {string} */
                                    section: "initial" | "prior" | "scene" | "input" | "presentation" | "call" | "administrator" | "measure-scene" | "measure-diff";
                                    /** Format: uuid */
                                    sceneId: string | null;
                                    /** Format: uuid */
                                    inputId: string | null;
                                    value: unknown;
                                }[];
                                next: number | null;
                                fetched: {
                                    offset: number;
                                    count: number;
                                    total: number;
                                    complete: boolean;
                                };
                                retention: string;
                            } & {
                                [key: string]: unknown;
                            }) | {
                                [key: string]: unknown;
                            };
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/catalog/worlds": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    before?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            items: {
                                /** Format: uuid */
                                id: string;
                                title: string;
                                description: string;
                                playerSettings?: string;
                                /** @enum {string} */
                                combatMode: "pve" | "pvp";
                                accepting: boolean;
                                /** @description 招待待ちの登録を /auth/waitlist?world=<世界ID> で案内している */
                                waitlist: boolean;
                                canJoin: boolean;
                                /** @enum {string} */
                                joinBlock?: "WORLD_INVITATION_REQUIRED" | "PLAYER_LIMIT_REACHED";
                            }[];
                            /** Format: uuid */
                            next: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/catalog/worlds/{id}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            title: string;
                            description: string;
                            playerSettings?: string;
                            /** @enum {string} */
                            combatMode: "pve" | "pvp";
                            accepting: boolean;
                            /** @description 招待待ちの登録を /auth/waitlist?world=<世界ID> で案内している */
                            waitlist: boolean;
                            canJoin: boolean;
                            /** @enum {string} */
                            joinBlock?: "WORLD_INVITATION_REQUIRED" | "PLAYER_LIMIT_REACHED";
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/catalog/presets": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    before?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            items: {
                                /** Format: uuid */
                                id: string;
                                title: string;
                                description: string;
                                version: number;
                            }[];
                            /** Format: uuid */
                            next: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/players": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    before?: string;
                };
                header?: never;
                path: {
                    id: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            items: {
                                /** Format: uuid */
                                id: string;
                                /** Format: uuid */
                                actorId: string | null;
                                /** @enum {string} */
                                state: "joining" | "ready" | "paused";
                                name?: string | null;
                                icon?: string | null;
                                at: number;
                            }[];
                            /** Format: uuid */
                            next: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/players/{playerId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    playerId: string;
                };
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            player: {
                                /** Format: uuid */
                                id: string;
                                /** Format: uuid */
                                actorId: string | null;
                                /** @enum {string} */
                                state: "joining" | "ready" | "paused";
                                name?: string | null;
                                icon?: string | null;
                                at: number;
                            } | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/players/{playerId}/icon": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    playerId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        image: string | null;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            image: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/worlds/{id}/npcs/{actorId}/icon": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: {
            parameters: {
                query?: never;
                header?: never;
                path: {
                    id: string;
                    actorId: string;
                };
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        image: string | null;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            image: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/account/legacy": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    before?: string;
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            subjectId: string;
                            version: string;
                            linked: boolean;
                            total: number;
                            items: {
                                /** Format: uuid */
                                id: string;
                                prompt: string;
                                /** Format: uuid */
                                actorId: string | null;
                            }[];
                            /** Format: uuid */
                            next: string | null;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/player-devices": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: {
            parameters: {
                query?: never;
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody: {
                content: {
                    "application/json": {
                        /** Format: uuid */
                        requestId: string;
                        /** Format: uuid */
                        worldId: string;
                        secret: string;
                        character?: string;
                        icon?: string | null;
                    };
                };
            };
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** Format: uuid */
                            id: string;
                            userCode: string;
                            verificationPath: string;
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/player-device": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: {
            parameters: {
                query?: {
                    welcome?: "1";
                };
                header?: never;
                path?: never;
                cookie?: never;
            };
            requestBody?: never;
            responses: {
                /** @description Default Response */
                200: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            /** @enum {boolean} */
                            legalConsentRequired?: true;
                            /** Format: uuid */
                            id: string;
                            /** Format: uuid */
                            worldId: string;
                            /** @enum {string} */
                            combatMode?: "pve" | "pvp";
                            /** Format: uuid */
                            actorId: string | null;
                            /** Format: uuid */
                            joinId: string | null;
                            /** Format: uuid */
                            presetId: string | null;
                            presetVersion: number | null;
                            character?: string;
                            welcome?: {
                                worldName: string;
                                playerName: string;
                                dailySpLimit: number;
                                dailySpResetTime: string;
                                /** Format: uri */
                                webUrl?: string;
                            };
                            /** @enum {string} */
                            state: "authorization_pending" | "authorized" | "joining" | "paused" | "ready";
                        };
                    };
                };
                /** @description Default Response */
                400: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                401: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                403: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                404: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                409: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                500: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
                /** @description Default Response */
                503: {
                    headers: {
                        [name: string]: unknown;
                    };
                    content: {
                        "application/json": {
                            code: string;
                            message: string;
                            callsUsed?: number;
                        };
                    };
                };
            };
        };
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        WorldConditionExpressionInput: {
            all: components["schemas"]["WorldConditionExpressionInput"][];
        } | {
            any: components["schemas"]["WorldConditionExpressionInput"][];
        } | {
            not: components["schemas"]["WorldConditionExpressionInput"];
        } | {
            eq: ((string) | (string))[];
        } | {
            id?: string | "$effect";
            /** @enum {string} */
            kind?: "has" | "effect" | "happen" | "see" | "interpret" | "status";
            source?: string | ("$actor" | "$target" | "$effect");
            target?: string | ("$actor" | "$target" | "$effect");
            /** @enum {string|null} */
            role?: "content" | "about" | "use" | "skill" | "summary" | null;
            text?: string;
            named?: string;
        };
        WorldConditionExpression: {
            all: components["schemas"]["WorldConditionExpression"][];
        } | {
            any: components["schemas"]["WorldConditionExpression"][];
        } | {
            not: components["schemas"]["WorldConditionExpression"];
        } | {
            eq: ((string) | (string))[];
        } | {
            id?: string | "$effect";
            /** @enum {string} */
            kind?: "has" | "effect" | "happen" | "see" | "interpret" | "status";
            source?: string | ("$actor" | "$target" | "$effect");
            target?: string | ("$actor" | "$target" | "$effect");
            /** @enum {string|null} */
            role?: "content" | "about" | "use" | "skill" | "summary" | null;
            text?: string;
            named?: string;
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export type operations = Record<string, never>;
