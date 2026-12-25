/**
 * List of keywords that identify secret environment variables
 */
export const SECRET_ENV_KEYWORDS = ['key', 'secret', 'token', 'password'];

/**
 * Check if an environment variable key should be treated as secret
 * @param key The environment variable key to check
 * @returns True if the key contains any of the secret keywords
 */
export const isSecretEnvVar = (key: string): boolean => 
  SECRET_ENV_KEYWORDS.some(keyword => key.toLowerCase().includes(keyword));

/**
 * Check if a custom HTTP header key should be treated as secret (#84). Reuses the same
 * keyword logic as environment variables, plus the explicit rule that a header named
 * `Authorization` is always secret even though "authorization" contains none of the keywords.
 * @param key The header name to check
 * @returns True if the header should be masked/encrypted by default
 */
export const isSecretHeaderKey = (key: string): boolean =>
  isSecretEnvVar(key) || key.trim().toLowerCase() === 'authorization';
