/** A request the user can fix. `errors` are plain sentences shown next to the form. */
export class InputError extends Error {
  constructor(public errors: string[]) {
    super(errors[0] ?? 'Some fields are not valid.');
  }
}

export class NotFoundError extends Error {}
export class ForbiddenError extends Error {}
export class ConflictError extends Error {}
/** Too many attempts; the person must wait. */
export class TooManyError extends Error {}
