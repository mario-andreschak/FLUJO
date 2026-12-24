/** @jest-environment ./jest.environment.jsdom.cjs */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AgentTurnedOffNote from '@/frontend/components/Chat/AgentTurnedOffNote';
import { personasService } from '@/frontend/services/personas';
import type { Persona } from '@/shared/types/enduringAgent';

const agent = (lifecycleState: Persona['lifecycleState']) => ({ id: 'ada', name: 'Ada', lifecycleState } as Persona);

it('says in the chat that messages wait for an agent that is turned off, and turns it on', async () => {
  const list = jest.spyOn(personasService, 'list').mockResolvedValue([agent('disabled')]);
  const update = jest.spyOn(personasService, 'update').mockImplementation(async () => {
    list.mockResolvedValue([agent('idle')]);
    return undefined as never;
  });
  render(<AgentTurnedOffNote personaId="ada" refreshKey="1" />);
  expect(await screen.findByText('“Ada” is turned off. Your messages wait until you turn it on.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
  await waitFor(() => expect(screen.queryByText(/is turned off/)).not.toBeInTheDocument());
  expect(update).toHaveBeenCalledWith('ada', { lifecycleState: 'idle' });
});

it('says that something went wrong with the agent, and gets it going again', async () => {
  const list = jest.spyOn(personasService, 'list').mockResolvedValue([agent('error')]);
  const recover = jest.spyOn(personasService, 'recoverRuntime').mockRejectedValueOnce(new Error('It still works'));
  render(<AgentTurnedOffNote personaId="ada" refreshKey="1" />);
  expect(await screen.findByText(/Something went wrong with “Ada”\. Your messages wait/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Get it going again' }));
  expect(await screen.findByText(/That did not work\. Try again in a moment\./)).toBeInTheDocument();

  recover.mockImplementation(async () => { list.mockResolvedValue([agent('idle')]); });
  fireEvent.click(screen.getByRole('button', { name: 'Get it going again' }));
  await waitFor(() => expect(screen.queryByText(/Something went wrong/)).not.toBeInTheDocument());
  expect(recover).toHaveBeenLastCalledWith('ada');
});

it('says nothing while the agent is on', async () => {
  const list = jest.spyOn(personasService, 'list').mockResolvedValue([agent('idle')]);
  const { container } = render(<AgentTurnedOffNote personaId="ada" refreshKey="1" />);
  await waitFor(() => expect(list).toHaveBeenCalled());
  expect(container).toBeEmptyDOMElement();
});
