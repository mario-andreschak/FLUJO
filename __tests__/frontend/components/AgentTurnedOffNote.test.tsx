/** @jest-environment jsdom */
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

it('says nothing while the agent is on', async () => {
  const list = jest.spyOn(personasService, 'list').mockResolvedValue([agent('idle')]);
  const { container } = render(<AgentTurnedOffNote personaId="ada" refreshKey="1" />);
  await waitFor(() => expect(list).toHaveBeenCalled());
  expect(container).toBeEmptyDOMElement();
});
