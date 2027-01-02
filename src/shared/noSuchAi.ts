/** What a service answered instead of doing the work. */
interface Refused {
  httpStatus?: number;
  code?: string;
  message?: string;
}

/** What OpenAI and Codex call a model that an account does not have. */
const NO_SUCH_MODEL = new Set(['model_not_found', 'modelNotFound']);

/** A service also answers 404 when the AI is there but cannot do what was asked, such as use tools, or the settings of the account there leave it out. */
const IS_THERE = /\bsupport|\bpolicy\b|\ballowed providers\b/i;

/** Nobody answers to this name at this address: the name is wrong, the address is, or the model is gone. */
export const isNoSuchAi = ({ httpStatus, code = '', message = '' }: Refused): boolean =>
  NO_SUCH_MODEL.has(code) || (httpStatus === 404 && !IS_THERE.test(message));

const NAMED_AS_GONE = /not.found|not exist|no endpoints found|not a valid model/i;

/** The service itself says that it does not have the model `name`. A wrong address answers 404 too, but names no model. */
export const isModelGone = (name: string, { httpStatus, code = '', message = '' }: Refused): boolean =>
  NO_SUCH_MODEL.has(code)
  || ((httpStatus === 404 || httpStatus === 400) && message.includes(name) && NAMED_AS_GONE.test(message) && !/\bpolicy\b|\ballowed providers\b|\btool use\b/i.test(message));
