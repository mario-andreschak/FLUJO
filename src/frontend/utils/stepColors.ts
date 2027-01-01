import type { NodeType } from '@/shared/types/flow';

/** One colour for each kind of step, as bright as all the others, so that none shouts. Automations share theirs, whether they start or are started. */
export const stepColors = {
  light: {
    start: '#666b7e',
    process: '#5546d8',
    human: '#ba3535',
    subflow: '#9d5900',
    static: '#6e7204',
    finish: '#058141',
    resource: '#087c77',
    mcp: '#0573aa',
    signal: '#ab3782',
    trigger: '#ab3782',
  },
  dark: {
    start: '#b1b6cb',
    process: '#9a8dff',
    human: '#ff958e',
    subflow: '#f2a359',
    static: '#babf55',
    finish: '#72cf8e',
    resource: '#21d1ca',
    mcp: '#65c1fe',
    signal: '#f294ca',
    trigger: '#f294ca',
  },
} as const satisfies Record<'light' | 'dark', Record<NodeType, string>>;
