/*
 * Runs before the app has finished downloading: asks the server who is logged in, so the answer is on
 * its way while the app loads instead of after (auth.tsx reads window.__mrpMe once).
 * Resolves to the user, null when nobody is logged in, or undefined on any other outcome
 * (offline, error): then the app asks again by itself.
 */
window.__mrpMe = fetch('/api/auth/me', { credentials: 'same-origin' })
  .then(function (response) {
    if (response.ok) return response.json();
    return response.status === 401 ? null : undefined;
  })
  .catch(function () { return undefined; });
