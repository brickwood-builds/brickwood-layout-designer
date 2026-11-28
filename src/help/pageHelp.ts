// Pages shared by both versions (print, report): open the help written for whichever one is showing.
import { HELP_TOPICS } from './topics';
import { NEXT_HELP_TOPICS } from '../next/help';

export function pageHelp(start: string) {
  const next = typeof document !== 'undefined' && document.body.classList.contains('nx-page');
  const topics = next ? NEXT_HELP_TOPICS : HELP_TOPICS;
  return { topics, start: topics.some((t) => t.id === start) ? start : topics[0]!.id };
}
