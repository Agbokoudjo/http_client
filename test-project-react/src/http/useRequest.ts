import { useEffect, useState } from 'react';
import { HttpFetchError } from '@wlindabla/http_client';
import { createRequest } from './client';

export interface RequestState<T> { loading: boolean; data?: T; status?: number; error?: string }

/**
 * Loads `path` when the component mounts and CANCELS the request when it unmounts.
 * The cleanup is what React expects: in StrictMode it runs right after the first effect.
 */
export function useRequest<T>(path: string, onSend?: () => void): RequestState<T> {
    const [state, setState] = useState<RequestState<T>>({ loading: true });

    useEffect(() => {
        const request = createRequest(path);
        let active = true;
        onSend?.();
        request.handle().then(
            (response) => { if (active) setState({ loading: false, data: response.data as T, status: response.statusCode }); },
            (error) => {
                // A cancellation is expected after an unmount: it is not an error to show.
                if (active && !(error instanceof HttpFetchError && request.isCancelled)) setState({ loading: false, error: String(error?.message ?? error) });
            },
        );
        return () => { active = false; request.cancel(); };
    }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

    return state;
}
