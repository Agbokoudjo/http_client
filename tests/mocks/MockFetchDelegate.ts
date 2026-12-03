import { FetchDelegateInterface ,FetchRequestInterface} from "../../src";



export class MockFetchDelegate implements FetchDelegateInterface {
    public calls: {
        prepareRequest: FetchRequestInterface[];
        requestStarted: FetchRequestInterface[];
        requestFinished: FetchRequestInterface[];
        requestErrored: Array<{ request: FetchRequestInterface; error: Error }>;
        requestFailed: Array<{ request: FetchRequestInterface; response: any }>;
        requestSucceeded: Array<{ request: FetchRequestInterface; response: any }>;
        requestPrevented: Array<{ request: FetchRequestInterface; response: any }>;
    } = {
            prepareRequest: [],
            requestStarted: [],
            requestFinished: [],
            requestErrored: [],
            requestFailed: [],
            requestSucceeded: [],
            requestPrevented: []
        };

    prepareRequest(request: FetchRequestInterface): void {
        this.calls.prepareRequest.push(request);
    }

    requestStarted(request: FetchRequestInterface): void {
        this.calls.requestStarted.push(request);
    }

    requestFinished(request: FetchRequestInterface): void {
        this.calls.requestFinished.push(request);
    }

    requestErrored(request: FetchRequestInterface, error: Error): void {
        this.calls.requestErrored.push({ request, error });
    }

    requestFailedWithResponse(request: FetchRequestInterface, response: any): void {
        this.calls.requestFailed.push({ request, response });
    }

    requestSucceededWithResponse(request: FetchRequestInterface, response: any): void {
        this.calls.requestSucceeded.push({ request, response });
    }

    requestPreventedHandlingResponse(request: FetchRequestInterface, response: any): void {
        this.calls.requestPrevented.push({ request, response });
    }

    reset(): void {
        this.calls = {
            prepareRequest: [],
            requestStarted: [],
            requestFinished: [],
            requestErrored: [],
            requestFailed: [],
            requestSucceeded: [],
            requestPrevented: []
        };
    }
}