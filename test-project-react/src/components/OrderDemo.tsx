import { useState } from 'react';
import { createRequest } from '../http/client';
import { resetServer, serverState } from '../http/env';

/** A "Pay" button whose first response is lost: IdempotencyKeySubscriber must prevent a duplicate order. */
export function OrderDemo() {
    const [result, setResult] = useState<string>('');
    const [orders, setOrders] = useState<number | null>(null);

    async function pay() {
        await resetServer();
        setResult('sending…');
        const response = await createRequest('orders?lostResponse=1', {
            methodSend: 'POST', data: { item: 7 }, retryCount: 3, retryMethods: ['POST'],
        }).handle();
        setResult(`HTTP ${response.statusCode}`);
        setOrders((await serverState()).orders.length);
    }

    return (
        <section>
            <h2>Retried payment</h2>
            <button data-testid="pay" onClick={pay}>Pay (the first response is lost)</button>
            <p>Answer: <strong data-testid="pay-result">{result || '…'}</strong> · orders created on the server: <strong data-testid="orders">{orders ?? '…'}</strong></p>
        </section>
    );
}
