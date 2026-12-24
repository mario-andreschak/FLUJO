export function readOnlyFlyRunner(): never {
  throw new Error('The cloud part of FACTORY does not run in Jest.');
}
