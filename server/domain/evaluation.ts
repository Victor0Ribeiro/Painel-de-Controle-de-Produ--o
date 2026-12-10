/*
 * Skill evaluation math, ported from dashv2 (public/js/metrics.js). Pure functions with no I/O:
 * used by the server and by the "Colaboradores" dashboard in the browser.
 */

export interface EvalSkill {
  id: number;
  name: string;
}

export interface EvalSector {
  id: number;
  name: string;
  leader_id: number | null;
}

export interface EvalPerson {
  id: number;
  name: string;
  registration: string;
  sector_id: number | null;
  /** skill id → score 0–10 (missing when not evaluated). */
  scores: Record<number, number>;
}

export interface GroupScore {
  members: number;
  bySkill: Record<number, number | null>;
  average: number | null;
}

/** Average of the numeric values; null when there is none. */
export function mean(values: ReadonlyArray<number | null | undefined>): number | null {
  const numbers = values.filter((value): value is number => typeof value === 'number');
  if (numbers.length === 0) return null;
  return numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
}

/** A person's average over the given skills. */
export function personAverage(person: EvalPerson, skillIds: readonly number[]): number | null {
  return mean(skillIds.map((id) => person.scores[id]));
}

/** Group averages per skill and overall (each person weighs the same in the overall average). */
export function groupScore(members: readonly EvalPerson[], skillIds: readonly number[]): GroupScore {
  const bySkill: Record<number, number | null> = {};
  for (const id of skillIds) bySkill[id] = mean(members.map((member) => member.scores[id]));
  return { members: members.length, bySkill, average: mean(members.map((member) => personAverage(member, skillIds))) };
}

export function sectorMembers(sector: EvalSector, people: readonly EvalPerson[]): EvalPerson[] {
  return people.filter((person) => person.sector_id === sector.id);
}

/** Whole sector (leader included): used to compare sectors with each other. */
export function sectorScore(sector: EvalSector, people: readonly EvalPerson[], skillIds: readonly number[]): GroupScore {
  return groupScore(sectorMembers(sector, people), skillIds);
}

/** The leader's team: the other members of the sector, so the score reflects the team they lead. */
export function teamScore(sector: EvalSector, people: readonly EvalPerson[], skillIds: readonly number[]): GroupScore {
  return groupScore(sectorMembers(sector, people).filter((person) => person.id !== sector.leader_id), skillIds);
}

/** Sector led by the person, or null. */
export function ledSector(person: Pick<EvalPerson, 'id'>, sectors: readonly EvalSector[]): EvalSector | null {
  return sectors.find((sector) => sector.leader_id === person.id) ?? null;
}
