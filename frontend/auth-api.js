(function attachAuthApi(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.SAHRA_AUTH_API = api;
  }
})(globalThis, function createAuthApi() {
  function createRequestClient({
    baseUrl = '',
    diagnostics,
    fetchImpl = globalThis.fetch,
    onFailure = () => {},
    timeoutMs = 60000,
  }) {
    const apiBase = String(baseUrl || '').replace(/\/+$/, '');
    const getApiUrl = (path) => {
      const cleanPath = String(path).replace(/^\/+/, '');
      return apiBase ? `${apiBase}/${cleanPath}` : `/${cleanPath}`;
    };

    async function request(path, body) {
      const controller = new AbortController();
      let timedOut = false;
      const timeoutId = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);

      let response;
      try {
        response = await fetchImpl(getApiUrl(path), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } catch (requestError) {
        const error = diagnostics.createNetworkError(requestError, timedOut);
        onFailure({
          kind: error.kind,
          path,
          status: null,
          errorName: error.errorName,
          errorMessage: error.errorMessage,
          timedOut: error.timedOut,
        }, body);
        throw error;
      } finally {
        clearTimeout(timeoutId);
      }

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = diagnostics.createHttpError(response.status, data);
        onFailure({
          kind: error.kind,
          path,
          status: error.status,
          code: data.code,
          message: data.message,
          timedOut: false,
        }, body);
        throw error;
      }
      return data;
    }

    return { request };
  }

  return { createRequestClient };
});
