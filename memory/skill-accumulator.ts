/**
 * Skill Accumulator — Hermes-style skill learning
 * 
 * From Hermes Agent: "After successful tasks, the agent extracts the procedure
 * and saves it as a reusable skill. The more you use it, the smarter it gets."
 * 
 * Skills are stored as markdown files + embeddings for retrieval.
 */

import { OllamaClient } from '../core/ollama-client.js';
import { config } from '../core/config.js';
import type { SkillEntry } from './types.js';
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'fs';
import { resolve, join } from 'path';

const SKILL_EXTRACTION_PROMPT = `You are a skill extraction engine. Given a successful task, create a reusable skill document.

Return a JSON object with:
{
  "name": "short-kebab-case-name",
  "description": "One line describing what this skill does",
  "whenToUse": "Conditions that should trigger using this skill",
  "steps": ["Step 1...", "Step 2...", ...],
  "example": "A concrete example of applying this skill"
}

Be specific and actionable. The skill should be reusable for similar tasks in the future.`;

export class SkillAccumulator {
  private ollama: OllamaClient;
  private skillsDir: string;
  private cache: Map<string, SkillEntry> = new Map();

  constructor(ollama?: OllamaClient, skillsDir?: string) {
    this.ollama = ollama || new OllamaClient();
    this.skillsDir = skillsDir || resolve(config.projectRoot, 'learned-skills');

    if (!existsSync(this.skillsDir)) {
      mkdirSync(this.skillsDir, { recursive: true });
    }

    this.loadExistingSkills();
  }

  /**
   * Extract a skill from a successful task and save it
   */
  async extractSkill(
    taskDescription: string,
    steps: string[],
    outcome: 'success' | 'failure'
  ): Promise<SkillEntry | null> {
    if (outcome === 'failure') return null;

    const input = `Task: ${taskDescription}\nSteps taken:\n${steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\nOutcome: ${outcome}`;

    const response = await this.ollama.chat(
      [
        { role: 'system', content: SKILL_EXTRACTION_PROMPT },
        { role: 'user', content: input },
      ],
      { temperature: 0.2, maxTokens: 2048 }
    );

    const parsed = this.parseSkillResponse(response);
    if (!parsed) return null;

    const skill: SkillEntry = {
      name: parsed.name || 'unnamed-skill',
      description: parsed.description || taskDescription,
      whenToUse: parsed.whenToUse || 'Similar tasks',
      steps: parsed.steps || steps,
      example: parsed.example,
      createdAt: new Date().toISOString(),
      usageCount: 0,
    };

    // Generate embedding for skill matching
    const skillText = `${skill.name} ${skill.description} ${skill.whenToUse}`;
    skill.embedding = await this.ollama.embed(skillText);

    // Save to disk
    this.saveSkill(skill);
    this.cache.set(skill.name, skill);

    return skill;
  }

  /**
   * Find relevant skills for a task using embedding similarity
   */
  async findSkill(task: string, topK: number = 3): Promise<Array<{ skill: SkillEntry; similarity: number }>> {
    const taskEmbed = await this.ollama.embed(task);
    const results: Array<{ skill: SkillEntry; similarity: number }> = [];

    for (const skill of this.cache.values()) {
      if (!skill.embedding) continue;

      const sim = this.cosineSimilarity(taskEmbed, skill.embedding);
      if (sim > 0.5) {
        results.push({ skill, similarity: sim });
      }
    }

    return results
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, topK);
  }

  /**
   * Record that a skill was used (boosts future retrieval)
   */
  recordUsage(skillName: string): void {
    const skill = this.cache.get(skillName);
    if (skill) {
      skill.usageCount++;
      this.saveSkill(skill);
    }
  }

  /**
   * List all learned skills
   */
  listSkills(): SkillEntry[] {
    return Array.from(this.cache.values())
      .sort((a, b) => b.usageCount - a.usageCount);
  }

  private saveSkill(skill: SkillEntry): void {
    const md = `# ${skill.name}\n\n${skill.description}\n\n## When to Use\n${skill.whenToUse}\n\n## Steps\n${skill.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\n## Example\n${skill.example || 'N/A'}\n\n---\n_Created: ${skill.createdAt} | Usage count: ${skill.usageCount}_\n`;

    const mdPath = join(this.skillsDir, `${skill.name}.md`);
    writeFileSync(mdPath, md, 'utf-8');

    // Save metadata (including embedding) as JSON sidecar
    const jsonPath = join(this.skillsDir, `${skill.name}.json`);
    writeFileSync(jsonPath, JSON.stringify(skill, null, 2), 'utf-8');
  }

  private loadExistingSkills(): void {
    try {
      const files = readdirSync(this.skillsDir).filter(f => f.endsWith('.json'));
      for (const file of files) {
        try {
          const content = readFileSync(join(this.skillsDir, file), 'utf-8');
          const skill = JSON.parse(content) as SkillEntry;
          this.cache.set(skill.name, skill);
        } catch { /* skip corrupt files */ }
      }
    } catch { /* dir doesn't exist yet */ }
  }

  private cosineSimilarity(a: number[], b: number[]): number {
    if (a.length !== b.length || a.length === 0) return 0;
    let dot = 0, normA = 0, normB = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    return denom === 0 ? 0 : dot / denom;
  }

  private parseSkillResponse(response: string): Partial<SkillEntry> | null {
    try {
      const jsonMatch = response.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        return JSON.parse(jsonMatch[0]);
      }
    } catch { /* fall through */ }
    return null;
  }
}
