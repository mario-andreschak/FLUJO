const processAliveThroughHelper = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow process.kill(pid, 0); use isRuntimeProcessIdentityAlive or processAlive' },
    schema: [],
    messages: {
      ownCheck: 'process.kill(pid, 0) says only that a process has this number now. In a container FLUJO has the same number after every start, so it takes its own old mark for somebody at work and waits for ever. Write await getRuntimeProcessIdentity() into the mark and ask isRuntimeProcessIdentityAlive(mark), both from src/backend/services/enduringAgents/runtimeLock.ts. For a program FLUJO itself started a moment ago use processAlive from src/utils/process/processAlive.ts.',
    },
  },
  create(context) {
    return {
      "CallExpression[callee.object.name='process'][callee.property.name='kill'][arguments.1.value=0]"(node) {
        context.report({ node, messageId: 'ownCheck' });
      },
    };
  },
};

export default processAliveThroughHelper;
