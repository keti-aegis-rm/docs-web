// Shared by the tests and the local run: throwaway app credentials and the function's settings.
import { generateKeyPairSync, randomBytes } from 'node:crypto';

export function makeApp() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return { clientId: 'Iv-demo', clientSecret: randomBytes(12).toString('hex'), installationId: '42', privateKey, publicKey };
}

export const makeEnv = (app, over = {}) => ({
  GITHUB_API: 'https://api.github.test', GITHUB_WEB: 'https://github.test',
  DOCS_REPO: 'demo/docs', DOCS_BRANCH: 'main', WEB_URL: 'https://pages.test/docs-web/',
  ADMIN_LOGINS: 'boss', MAX_UPLOAD_BYTES: '20971520',
  APP_CLIENT_ID: app.clientId, APP_CLIENT_SECRET: app.clientSecret, APP_INSTALLATION_ID: app.installationId,
  APP_PRIVATE_KEY: app.privateKey, SESSION_KEY: randomBytes(32).toString('base64'), ...over,
});
