import { FlowNode } from '@/frontend/types/flow/flow';
import { Edge } from '@xyflow/react';
import { Model as SharedModel } from '@/shared/types/model';
import type { FlowAuthoringMode } from '@/utils/shared/flowAuthoringProfile';
import type { FlujoSystemPromptSectionId } from '@/shared/utils/flujoSystemPrompt';

// Re-export the shared Model type
export type Model = SharedModel;

export interface ProcessNodePropertiesModalProps {
    open: boolean;
    node: FlowNode | null;
    onClose: () => void;
    onSave: (nodeId: string, data: ProcessNodeData) => void;
    flowEdges?: Edge[];
    flowNodes?: FlowNode[];
    flowId?: string; // Added flowId property
    /**
     * Adds an MCP node bound to the given server to the flow and connects it
     * to this Process node — the connect-a-server shortcut in the Server
     * Tools tab, so the user doesn't have to leave the modal to wire up
     * tools.
     */
    onConnectMcpServer?: (serverName: string) => void;
    /** Guided hides runtime plumbing while preserving every stored property. */
    authoringMode?: FlowAuthoringMode;
    /** Whether the caller is configuring a freshly-created draft or editing an existing node. */
    mode?: 'create' | 'edit';
}

export interface ProcessNodeData {
    id?: string;
    label: string;
    type: string;
    description?: string;
    properties: ProcessNodeProperties;
}

export interface ProcessNodeProperties extends Record<string, unknown> {
    boundModel?: string;
    modelName?: string;
    nameIsCustom?: boolean;
    promptTemplate?: string;
    systemPromptPolicy?: 'stable' | 'per-turn';
    excludeModelPrompt?: boolean;
    excludeStartNodePrompt?: boolean;
    excludeSystemPrompt?: boolean;
    excludeSystemPromptSections?: FlujoSystemPromptSectionId[];
    inputMode?: 'full-history' | 'latest-message' | 'isolated';
    isolatedPrompt?: string;
    allowCallerPrompt?: boolean;
    outputMode?: 'full-conversation' | 'latest-message';
    enableTodoTool?: boolean;
    toolLoading?: import('@/shared/types/flow/toolLoading').ToolLoadingMode;
    codeMode?: import('@/shared/types/flow/toolLoading').CodeModeSetting;
    /** #1226: this step's own tool result size limit; absent = the workspace setting. */
    toolResultLimit?: import('@/shared/toolResultLimit').StepToolResultLimit;
    requireApprovalFor?: string[];
    requireApprovalForWrites?: boolean;
    personaTools?: unknown;
    captureVariable?: string;
    captureResource?: string;
    captureKv?: string;
    reasoningEffort?: string;
}

export interface PropertyDefinition {
    key: string;
    label: string;
    type: 'text' | 'number' | 'select' | 'boolean';
    multiline?: boolean;
    rows?: number;
    min?: number;
    max?: number;
    step?: number;
    options?: string[];
    optionLabels?: Record<string, string>;
    emptyLabel?: string;
    helperText?: string;
}
