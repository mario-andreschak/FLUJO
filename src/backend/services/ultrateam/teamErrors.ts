/** A team change or read that cannot be done, in plain words, with the HTTP status the API answers with. */
export class UltrateamActionError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'UltrateamActionError';
  }
}
