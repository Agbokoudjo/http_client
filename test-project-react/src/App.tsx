import { ScenarioRunner } from './components/ScenarioRunner';
import { StrictModeDemo } from './components/StrictModeDemo';
import { SecureWidgets } from './components/SecureWidgets';
import { OrderDemo } from './components/OrderDemo';
import { API } from './http/env';

export function App() {
    return (
        <main>
            <h1>@wlindabla/http_client in React</h1>
            <p>Page: <code>{location.origin}</code> · API: <code>{API}</code> (two origins: real CORS) · React runs in StrictMode.</p>
            <ScenarioRunner />
            <StrictModeDemo />
            <SecureWidgets />
            <OrderDemo />
        </main>
    );
}
