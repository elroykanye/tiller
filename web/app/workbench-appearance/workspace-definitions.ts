import type { WorkspaceDefinition, WorkspaceKind, WorkspaceSelection } from './types';

export const workspaceDefinitions:Record<string,WorkspaceDefinition> = {
  developer: {
    kind: 'developer',layout:'development',homeTitle:'Command center',chatHeading:'Project chats',searchLabel:'Search files',composerActions:[],
    label: 'Developer',
    description: 'Coordinate sessions, inspect code, and move reviewed work to delivery.',
    homeLabel: 'Command center',
    agentPresets: ['Implementer', 'Adversarial reviewer', 'Planner', 'Explorer', 'Release manager'],
    destinations: ['Sessions', 'Files', 'Changes', 'Pull requests', 'Background tasks', 'Command center', 'Decisions', 'Ledger'],
    shortcuts: [
      { label: 'Search code', prompt: 'Search this project and explain the owning runtime path.' },
      { label: 'Review a diff', prompt: 'Review the current diff against its stated contract.' },
    ],
  },
  student: {
    kind: 'student',layout:'study',homeTitle:'Study desk',chatHeading:'Study chats',searchLabel:'Search course materials',
    composerActions:[
      ['Explain a concept','Explain the key concept in my attached notes using an example.'],
      ['Quiz me','Quiz me on my attached notes, one question at a time. Wait for my answer before giving feedback.'],
      ['Plan my studying','Help me plan my study sessions. Ask which topics and deadlines I need to cover.'],
    ],
    label: 'Student',
    description: 'Learn from your own materials, practise, and keep a realistic study rhythm.',
    homeLabel: 'Practice',
    agentPresets: ['Tutor', 'Quiz master', 'Study planner', 'Essay coach'],
    destinations: ['Study sessions', 'Courses', 'Course materials', 'Practice', 'Review list', 'Study plan'],
    shortcuts: [
      { label: 'Explain a concept', prompt: 'Use my selected notes and help me reason it through.' },
      { label: 'Quiz me', prompt: 'Create a short retrieval quiz from my selected notes.' },
    ],
  },
  researcher: {
    kind: 'researcher',layout:'research',homeTitle:'Research desk',chatHeading:'Research chats',searchLabel:'Search source files',
    composerActions:[
      ['Compare sources','Compare the attached sources. Identify where their evidence agrees and where it differs.'],
      ['Check a claim','Help me check a claim against the attached evidence. Quote the relevant passage and identify the source.'],
      ['Build a bibliography','Build a bibliography from the attached sources. Flag missing publication details.'],
    ],
    label: 'Researcher',
    description: 'Trace questions through sources, claims, analysis, and publication-ready drafts.',
    homeLabel: 'Evidence notebook',
    agentPresets: ['Literature scout', 'Critical reviewer', 'Methods checker', 'Data analyst', 'Editor'],
    destinations: ['Collections', 'Sources', 'Notes', 'Claims', 'Drafts', 'Bibliography'],
    shortcuts: [
      { label: 'Compare papers', prompt: 'Compare the selected papers, including methods and limitations.' },
      { label: 'Check a claim', prompt: 'Check this claim against its cited source and exact page.' },
    ],
  },
} satisfies Record<WorkspaceKind, WorkspaceDefinition>;
export const workspaceRoles=Object.values(workspaceDefinitions);
export const roleFor=(value:string|null)=>workspaceRoles.find(role=>role.label===value||role.kind===value)??workspaceDefinitions.developer;

export function changeWorkspace(
  current: WorkspaceSelection,
  workspace: WorkspaceKind,
  onWorkspaceChange?: (selection: WorkspaceSelection) => void,
) {
  const next: WorkspaceSelection = {
    workspace,
    conversationId: current.conversationId,
    projectId: current.projectId,
  };
  onWorkspaceChange?.(next);
  return next;
}

