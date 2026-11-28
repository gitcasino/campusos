import { neonConfig } from '@neondatabase/serverless';

neonConfig.fetchEndpoint = 'http://127.0.0.1:8788/sql';

const { default: app } = await import('./index');

export default app;
