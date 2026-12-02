
/*
 * This file is part of the project by AGBOKOUDJO Franck.
 *
 * (c) AGBOKOUDJO Franck <internationaleswebservices@gmail.com>
 * Phone: +229 0167 25 18 86
 * LinkedIn: https://www.linkedin.com/in/internationales-web-services-120520193/
 * Github: https://github.com/Agbokoudjo/form_validator
 * Company: INTERNATIONALES WEB APPS & SERVICES
 *
 * For more information, please feel free to contact the author.
 */
//src/core/DefaultFetchDelegate.ts
import {
    FetchDelegateInterface,
    FetchResponseInterface,
    FetchRequestInterface
} from "../contracts";

/**
 * Default delegate: does nothing.
 *
 * Every hook is a deliberate no-op. Parameters are prefixed with `_` so they
 * satisfy `noUnusedParameters` without producing any output (the previous
 * implementation printed each request to the console).
 * Extend it and override only the hooks you need.
 */
export class DefaultFetchDelegate implements FetchDelegateInterface {
    
    public prepareRequest(_request: FetchRequestInterface): void {}

    public requestStarted(_request: FetchRequestInterface): void {}

    public requestSucceededWithResponse(_request: FetchRequestInterface, _fetchResponse: FetchResponseInterface): void {}

    public requestPreventedHandlingResponse(_request: FetchRequestInterface, _fetchResponse: FetchResponseInterface): void {}

    public requestFailedWithResponse(_request: FetchRequestInterface, _response: FetchResponseInterface) {}
 
    public requestErrored(_request: FetchRequestInterface, _error: Error): void {}

    public requestFinished(_request: FetchRequestInterface): void {}
}

/** @deprecated Misspelled name kept for backward compatibility. Use {@link DefaultFetchDelegate}. */
export class DefaulFetchDelegate extends DefaultFetchDelegate { }