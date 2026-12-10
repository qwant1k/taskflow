import { Badge, fmtDateTime, VERDICT_LABEL, VERDICT_TONE } from './ui.jsx';

const CHECK_LABEL = { met: 'Подтверждено', partial: 'Частично', unverified: 'Требует проверки' };
const formatHours = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });

export function reviewRange(review) {
  return `${formatHours.format(review.hours_low)}–${formatHours.format(review.hours_high)}`;
}

function ReviewMetrics({ review }) {
  return <div className="row wrap">
    <Badge tone="brand">Сложность {review.complexity}/5</Badge>
    <Badge>{reviewRange(review)} ч</Badge>
    <Badge>Факт {formatHours.format(review.logged_hours)} ч</Badge>
    {review.verdict && <Badge tone={VERDICT_TONE[review.verdict]}>{VERDICT_LABEL[review.verdict]}</Badge>}
  </div>;
}

export function AppliedTaskReview({ review }) {
  if (!review) return null;
  return <div className="applied-review">
    <b>Принятая оценка ИИ</b>
    <ReviewMetrics review={review} />
    <span className="muted small">Фактическое время на момент анализа · {fmtDateTime(review.created_at)}</span>
  </div>;
}

export default function TaskAnalysis({ review, showMetrics = true }) {
  if (!review) return <p className="muted">Заключения пока нет.</p>;
  const { steps, questions, conclusion, checks } = review.analysis || {};
  return <div className="ai-box task-analysis">
    {showMetrics && <ReviewMetrics review={review} />}
    {review.summary && <p>{review.summary}</p>}
    {[['Как выполнить', steps], ['Что запросить у заказчика', questions], ['Риски', review.risks]].map(([name, items]) =>
      !!items?.length && <div key={name}><b>{name}</b><ul>{items.map((item, i) => <li key={i}>{item}</li>)}</ul></div>)}
    {conclusion && <div><b>Вывод по выполнению</b><p>{conclusion}</p></div>}
    {!!checks?.length && <dl className="analysis-checks">
      {checks.map((check, i) => <div key={i}><dt>{check.requirement}
        <Badge tone={check.state === 'met' ? 'ok' : 'warn'}>{CHECK_LABEL[check.state]}</Badge></dt>
        {check.evidence && <dd>{check.evidence}</dd>}</div>)}
    </dl>}
    <span className="small muted">{[review.source === 'llm' ? review.model : 'Эвристическая оценка', fmtDateTime(review.created_at)].join(' · ')}</span>
  </div>;
}
