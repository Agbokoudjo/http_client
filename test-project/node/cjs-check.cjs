// node/cjs-check.cjs
// The same package used from a CommonJS project: require() of every entry point, then a real request.
const { readFileSync } = require('node:fs');
const base = process.env.API_URL || 'http://localhost:3100';

(async () => {
    const pkg = JSON.parse(readFileSync(require.resolve('@wlindabla/http_client/package.json'), 'utf8'));
    let failed = 0;
    console.log(`\nCommonJS entry points of ${pkg.name}@${pkg.version}`);
    for (const key of Object.keys(pkg.exports)) {
        if (key.endsWith('package.json')) continue;
        const specifier = key === '.' ? pkg.name : `${pkg.name}/${key.slice(2)}`;
        try {
            const mod = require(specifier);
            console.log(`  ✓ require('${specifier}') (${Object.keys(mod).length} exports)`);
        } catch (error) {
            failed++;
            console.log(`  ✗ require('${specifier}'): ${error.message}`);
        }
    }

    try {
        const { FetchRequest, HttpFetchError, ScopingSubscriber } = require('@wlindabla/http_client');
        const { NodeEventDispatcher } = require('@wlindabla/event_dispatcher/node');
        const dispatcher = new NodeEventDispatcher();
        dispatcher.addSubscriber(new ScopingSubscriber({ baseUri: base + '/api/' }));
        const response = await new FetchRequest(undefined, dispatcher, { url: 'hello', retryCount: 1 }).handle();
        if (response.statusCode !== 200 || response.data.message !== 'hello') throw new Error('unexpected answer');
        const error = await new FetchRequest(undefined, dispatcher, { url: 'http://127.0.0.1:9/x', retryCount: 1 }).handle().catch((e) => e);
        if (!(error instanceof HttpFetchError)) throw new Error('error is not an HttpFetchError (two copies of the class?)');
        console.log('  ✓ a real request works from CommonJS and errors are HttpFetchError');
    } catch (error) {
        failed++;
        console.log(`  ✗ real request from CommonJS: ${error.message}`);
    }
    console.log(`\nCommonJS: ${failed ? failed + ' failed' : 'ok'}`);
    process.exit(failed ? 1 : 0);
})();
