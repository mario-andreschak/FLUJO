import React from 'react';
import { render, screen } from '@testing-library/react';
import { NodeSelectionModal } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/Canvas';
import { NodePalette } from '@/frontend/components/Flow/FlowManager/FlowBuilder/NodePalette';
import { getNodeTypes } from '@/frontend/components/Flow/FlowManager/FlowBuilder/nodeTypeCatalog';
import { validTargetTypesFor } from '@/frontend/components/Flow/FlowManager/FlowBuilder/Canvas/utils/connectionRules';
import { translate } from '@/frontend/i18n/core';

const t = ((key: never, values?: Record<string, string | number>) => translate('en', key, values)) as Parameters<typeof getNodeTypes>[0];

describe('one name per step type (#1510)', () => {
  it('the canvas quick-add menu uses the same step names as the side list', () => {
    render(<NodeSelectionModal open position={{ x: 0, y: 0 }} onClose={() => {}} onSelectNodeType={() => {}} sourceNodeType="process" />);
    const offered = getNodeTypes(t).filter(node => validTargetTypesFor('process', undefined).includes(node.type));
    expect(offered.length).toBeGreaterThan(0);
    for (const node of offered) expect(screen.getByText(node.label)).toBeInTheDocument();
    expect(screen.queryByText(/ node$/)).not.toBeInTheDocument();
  });

  it('the side list hover text has no broken characters', () => {
    render(<NodePalette authoringMode="advanced" />);
    const titled = Array.from(document.querySelectorAll('[title]')).map(element => element.getAttribute('title') ?? '');
    expect(titled.some(title => title.startsWith('Ask AI — '))).toBe(true);
    expect(titled.join(' ')).not.toMatch(/â€/);
  });
});
