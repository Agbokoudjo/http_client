import { describe, it, expect, beforeEach } from 'vitest';
import {MockFetchDelegate } from '../mocks';
import { FetchRequest } from "../../src";
import type { EventDispatcherInterface } from "@wlindabla/event_dispatcher";
import { createEventDispatcher } from "../helpers/dispatcher";
import { mockFetchJson } from "../helpers/mock-fetch";

describe('HTTP Client Integration', () => {
    let dispatcher: EventDispatcherInterface;
    let delegate: MockFetchDelegate;

    beforeEach(() => {
        dispatcher =createEventDispatcher();
        delegate = new MockFetchDelegate();
    });

    it('should make successful request', async () => {
        mockFetchJson({ ok: true });
        const request = new FetchRequest(
            delegate,
            dispatcher,
            { url: 'https://api.example.com/test', methodSend: 'GET' }
        );

        const response = await request.handle();
        expect(response.succeeded).toBe(true);
    });
});