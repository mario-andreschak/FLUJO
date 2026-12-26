import { seenPartOf } from '@/shared/utils/talkTurns';
import { answers, asks, calls, results, says } from '../frontend/chat/talk/talkFixtures';

/** What "Go back to here" says goes out of the chat is what the person sees there, not what FLUJO keeps. */
it('counts one answer for work of any length, and its steps', () => {
  expect(seenPartOf([
    asks('1'), calls('2', 'a', 'read_file', {}, 'I look.'), results('3', 'a'), calls('4', 'b'), results('5', 'b'), answers('6'),
  ])).toEqual({ own: 1, others: 0, answers: 1, steps: 2 });
});

it('keeps apart what the person wrote and what others wrote into the chat, and leaves out what nobody sees', () => {
  expect(seenPartOf([
    asks('1'), answers('2'), asks('3', 'From a goal', { goalTurn: { goalId: 'goal', round: 1 } }), answers('4'), asks('5'), says('user', '6', 'Hidden', { depth: 1 }),
  ])).toEqual({ own: 2, others: 1, answers: 2, steps: 0 });
});
