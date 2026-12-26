import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/utils/oauth');

export interface OAuthPopupOptions {
  url: string;
  windowName?: string;
  width?: number;
  height?: number;
  onSuccess?: (result: unknown) => void;
  onError?: (error: string) => void;
  onClose?: () => void;
  /** Reserved synchronously by the initiating click, before any async work. */
  popup?: Window;
}

export function reserveOAuthPopup(windowName: string): Window {
  const popup = window.open('about:blank', windowName, 'popup,width=600,height=700,scrollbars=yes,resizable=yes');
  if (!popup) throw new Error('Could not open the sign-in window. Allow popups for FLUJO and try Authenticate again.');
  return popup;
}

/**
 * Open OAuth popup window and handle the authentication flow. Resolves with nothing when the person closed the window:
 * from the home screen of a phone that is also how they come back after signing in, so whoever asked looks again.
 */
export function openOAuthPopup(options: OAuthPopupOptions): Promise<unknown> {
  const {
    url,
    windowName = 'oauth_popup',
    width = 600,
    height = 700,
    onSuccess,
    onError,
    onClose
  } = options;

  return new Promise((resolve, reject) => {
    // Calculate popup position (center of screen)
    const left = (window.screen.width - width) / 2;
    const top = (window.screen.height - height) / 2;

    // Popup window features
    const features = [
      `width=${width}`,
      `height=${height}`,
      `left=${left}`,
      `top=${top}`,
      'scrollbars=yes',
      'resizable=yes',
      'status=no',
      'toolbar=no',
      'menubar=no',
      'location=no'
    ].join(',');

    log.info('Opening OAuth popup', { origin: new URL(url).origin, windowName });

    // Open popup window
    const popup = options.popup ?? window.open(url, windowName, features);
    if (options.popup) options.popup.location.href = url;

    if (!popup) {
      const error = 'Failed to open popup window. Please check if popups are blocked.';
      log.error(error);
      onError?.(error);
      reject(new Error(error));
      return;
    }

    // Focus the popup
    popup.focus();

    let settled = false;
    const stopMonitoring = () => {
      settled = true;
      clearInterval(pollTimer);
      clearTimeout(deadlineTimer);
    };

    // Poll for popup closure or URL changes
    const pollTimer = setInterval(() => {
      if (settled) return;
      try {
        // Check if popup is closed
        if (popup.closed) {
          stopMonitoring();
          log.info('OAuth popup was closed by user');
          onClose?.();
          resolve(undefined);
          return;
        }

        // Try to access popup URL (will throw if cross-origin)
        let popupUrl: string;
        try {
          popupUrl = popup.location.href;
        } catch (e) {
          // Cross-origin, continue polling
          return;
        }

        // Check if we're back on our domain (callback URL)
        if (popupUrl.includes('/mcp')) {
          stopMonitoring();
          
          // Parse URL parameters
          const url = new URL(popupUrl);
          const oauthSuccess = url.searchParams.get('oauth_success');
          const oauthError = url.searchParams.get('oauth_error');
          const errorDescription = url.searchParams.get('error_description');

          // Close popup
          popup.close();

          if (oauthError) {
            const error = `OAuth error: ${oauthError}${errorDescription ? ` - ${errorDescription}` : ''}`;
            log.error('OAuth authentication failed', { oauthError, errorDescription });
            onError?.(error);
            reject(new Error(error));
          } else if (oauthSuccess) {
            log.info('OAuth authentication successful', { serverName: oauthSuccess });
            const result = { serverName: oauthSuccess };
            onSuccess?.(result);
            resolve(result);
          } else {
            const error = 'OAuth callback received but no success or error parameter found';
            log.error(error);
            onError?.(error);
            reject(new Error(error));
          }
        }
      } catch (error) {
        // Ignore cross-origin errors, continue polling
      }
    }, 1000);

    // Set timeout to prevent infinite polling
    const deadlineTimer = setTimeout(() => {
      if (settled) return;
      stopMonitoring();
      if (popup.closed) {
        log.info('OAuth popup was closed by user');
        onClose?.();
        resolve(undefined);
      } else {
        popup.close();
        const error = 'OAuth authentication timed out';
        log.error(error);
        onError?.(error);
        reject(new Error(error));
      }
    }, 300000); // 5 minutes timeout
  });
}
