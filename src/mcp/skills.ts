import { SkillsExtension, memorySkillFiles } from '@modelcontextprotocol/server/ext/skills';
import { bundledSkillFiles } from '../server/bundled-skills.js';

export function loadCanvasSkills(root?: string) {
  return SkillsExtension.load(memorySkillFiles(bundledSkillFiles(root)), { strict: true });
}
