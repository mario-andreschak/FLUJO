const processAliveThroughHelper = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow process.kill(pid, 0); use isRuntimeProcessIdentityAlive or processAlive' },
    schema: [{ enum: ['tests'] }],
    messages: {
      ownCheck: 'process.kill(pid, 0) says only that a process has this number now. In a container FLUJO has the same number after every start, so it takes its own old mark for somebody at work and waits for ever. Write await getRuntimeProcessIdentity() into the mark and ask isRuntimeProcessIdentityAlive(mark), both from src/backend/services/enduringAgents/runtimeLock.ts. For a program FLUJO itself started a moment ago use processAlive from src/utils/process/processAlive.ts.',
      inTests: 'A busy computer still lists a program for a moment after it has ended, and process.kill(pid, 0) then takes it for running, so the test fails by chance. Use isRunning(pid) from __tests__/helpers/isRunning.ts.',
    },
  },
  create(context) {
    const messageId = context.options[0] === 'tests' ? 'inTests' : 'ownCheck';
    return {
      "CallExpression[callee.object.name='process'][callee.property.name='kill'][arguments.1.value=0]"(node) {
        context.report({ node, messageId });
      },
    };
  },
};

export default processAliveThroughHelper;
