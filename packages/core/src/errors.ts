/**
 * A problem with user-supplied input, such as a missing field or a malformed key.
 * API controllers answer it with a 400; any other error is a 500.
 */
export class InvalidInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidInputError";
  }
}
