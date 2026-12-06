'use client';

import { Button, Flex, Select, Text } from '@radix-ui/themes';
import type { WorkspaceKind } from './types';
import { workspaceDefinitions } from './workspace-definitions';

const roles = Object.values(workspaceDefinitions);

export function WorkspaceRolePicker({ value, onChange, firstRun }: {
  value: WorkspaceKind;
  onChange: (role: WorkspaceKind) => void;
  firstRun?: boolean;
}) {
  if (firstRun) return <Flex direction="column" gap="3" role="group" aria-label="Choose how you work">
    {roles.map(role => <div key={role.kind}>
      <Button variant="soft" onClick={() => onChange(role.kind)}>{role.label}</Button>
      <Text as="p" size="2" color="gray">{role.description}</Text>
    </div>)}
  </Flex>;
  return <Select.Root value={value} onValueChange={next => {
    const role = roles.find(candidate => candidate.kind === next);
    if (role) onChange(role.kind);
  }}>
    <Select.Trigger aria-label="Workspace layout" variant="soft"/>
    <Select.Content>{roles.map(role => <Select.Item value={role.kind} key={role.kind}>{role.label}</Select.Item>)}</Select.Content>
  </Select.Root>;
}
