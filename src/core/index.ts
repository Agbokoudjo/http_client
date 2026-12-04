//src/core/index.ts
export {
    FetchResponse,
    MapStatusToResponseType,
    HttpResponse,
    parseHttpErrorResponse,
    responseTypeHandle,
    guardAgainstUnexpectedRedirect
} from "./FetchResponse";

export {
    FetchRequest,
    safeFetch,
    isNetworkError
} from "./FetchRequest";

export type {
    FetchErrorTranslatorConfig,
    FetchErrorTranslatorInterface
} from "./FetchErrorTranslator";

export {
    FetchErrorTranslator
} from "./FetchErrorTranslator";

export { DefaultFetchDelegate, DefaulFetchDelegate } from "./DefaultFetchDelegate";