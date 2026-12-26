'use client';

/**
 * @fileoverview One entry of an address's judgement ledger on the Judgements
 * tab of /system/address-tags.
 *
 * An entry is read by an admin deciding whether a tag is right, so it shows
 * the decision and whether it still stands before the reasoning: a superseded
 * entry is history, and reading it as current is the mistake the ledger
 * exists to prevent. An entry recorded automatically when a tag changed shows
 * what happened instead, and offers no revise control because it holds no
 * opinion to revise.
 */

import type { ReactNode } from 'react';
import { CornerDownRight } from 'lucide-react';
import type { IAddressTagJudgementEvidence, IAddressTagJudgementProposal, IAddressTagRecordedChange } from '@/types';
import { Badge, type BadgeTone } from '../../../../../../components/ui/Badge';
import { Button } from '../../../../../../components/ui/Button';
import { ClientTime } from '../../../../../../components/ui/ClientTime';
import { TronAddress } from '../../../../../../components/ui/TronAddress';
import type { IAddressTagJudgementView } from '../../../../../../modules/address-tags';
import styles from './JudgementsTab.module.scss';

/** Badge tone per decision, so a withdrawal and an assertion read apart at a glance. */
const DECISION_TONES: Record<IAddressTagJudgementView['decision'], BadgeTone> = {
    assert: 'success',
    withdraw: 'danger',
    hedge: 'warning',
    challenge: 'warning',
    note: 'neutral',
    change: 'info'
};

/** Badge label per kind of recorded change, so the list can be scanned without reading each sentence. */
const CHANGE_LABELS: Record<IAddressTagRecordedChange['kind'], string> = {
    added: 'tag added',
    removed: 'tag removed',
    renamed: 'tag renamed',
    expired: 'tag expired',
    'expiry-changed': 'expiry changed'
};

/**
 * Badge tone per proposal outcome. A lapsed approval added no tag, so the
 * success tone would read as a change that took effect.
 */
const PROPOSAL_OUTCOME_TONES: Record<IAddressTagJudgementProposal['outcome'], BadgeTone> = {
    approved: 'success',
    rejected: 'danger',
    lapsed: 'warning'
};

/** Characters of an entry id shown in the list; the full id is in the element's title. */
const SHORT_ID_LENGTH = 8;

/** Shorten an entry id for display, since a whole UUID per reference crowds the line. */
function shortId(id: string): string {
    return id.slice(0, SHORT_ID_LENGTH);
}

/**
 * Render one evidence reference in the form its kind calls for: an address as
 * the site's address chip, a URL as an outbound link, and anything else as
 * text.
 *
 * @param props - The evidence item.
 * @returns The reference.
 */
function EvidenceRef({ item }: { item: IAddressTagJudgementEvidence }) {
    let content: ReactNode;
    if (item.kind === 'address') {
        content = <TronAddress address={item.ref} />;
    } else if (item.kind === 'url') {
        content = (
            <a className="link" href={item.ref} target="_blank" rel="noopener noreferrer nofollow">
                {item.ref}
            </a>
        );
    } else {
        content = <code className={styles.evidence_ref}>{item.ref}</code>;
    }
    return content;
}

/** Props for one ledger entry. */
interface IJudgementEntryProps {
    /** The entry to show. */
    judgement: IAddressTagJudgementView;
    /** Ids of later entries that revised this one; empty when it still stands. */
    supersededBy: string[];
    /** Whether the form already lists this entry as one it revises. */
    isRevising: boolean;
    /** Add this entry to the form's supersedes list, so the next judgement revises it. */
    onRevise: (id: string) => void;
}

/**
 * One ledger entry: decision, standing, tags, author, time, reasoning, and
 * evidence, with a control that marks it as revised by the next judgement.
 *
 * @param props - The entry, what revised it, and the revise callback.
 * @returns The entry as a list item.
 */
export function JudgementEntry({ judgement, supersededBy, isRevising, onRevise }: IJudgementEntryProps) {
    const standing = supersededBy.length === 0;
    const author = judgement.author;
    return (
        <li className={standing ? styles.entry : `${styles.entry} ${styles['entry--superseded']}`}>
            <div className={styles.entry__header}>
                <div className={styles.badge_row}>
                    <Badge tone={DECISION_TONES[judgement.decision]}>
                        {judgement.change ? CHANGE_LABELS[judgement.change.kind] : judgement.decision}
                    </Badge>
                    {judgement.confidence && <Badge tone="neutral">{judgement.confidence} confidence</Badge>}
                    {!standing && <Badge tone="neutral">superseded</Badge>}
                    {judgement.proposal && (
                        <Badge tone={PROPOSAL_OUTCOME_TONES[judgement.proposal.outcome]}>
                            proposal to {judgement.proposal.action} {judgement.proposal.outcome === 'lapsed' ? 'lapsed, no tag added' : judgement.proposal.outcome}
                        </Badge>
                    )}
                    {judgement.tags.map((tag) => (
                        <span key={tag} className="chip">{tag}</span>
                    ))}
                </div>
                {standing && judgement.decision !== 'change' && (
                    <Button
                        variant="ghost"
                        icon={<CornerDownRight size={16} />}
                        onClick={() => onRevise(judgement.id)}
                        disabled={isRevising}
                        aria-label={`Revise judgement ${shortId(judgement.id)} with a new judgement`}
                    >
                        {isRevising ? 'Revising' : 'Revise'}
                    </Button>
                )}
            </div>

            <div className={styles.entry__meta}>
                <span title={judgement.id}>#{shortId(judgement.id)}</span>
                <span>
                    {author.kind} {author.id}{author.trigger ? ` via ${author.trigger}` : ''}
                </span>
                <ClientTime date={judgement.createdAt} format="datetime" />
                {judgement.proposal && <span>decided by {judgement.proposal.decidedBy}</span>}
            </div>

            <p className={styles.entry__reasoning}>{judgement.reasoning}</p>

            {judgement.evidence.length > 0 && (
                <ul className={styles.evidence_list} aria-label="Evidence">
                    {judgement.evidence.map((item, index) => (
                        <li key={`${item.kind}-${item.ref}-${index}`} className={styles.evidence_item}>
                            <Badge tone="info" size="xs">{item.kind}</Badge>
                            <EvidenceRef item={item} />
                            {item.note && <span className={styles.evidence_note}>{item.note}</span>}
                        </li>
                    ))}
                </ul>
            )}

            {(judgement.supersedes.length > 0 || !standing) && (
                <div className={styles.entry__meta}>
                    {judgement.supersedes.length > 0 && (
                        <span>
                            Revises {judgement.supersedes.map((id) => <span key={id} title={id}>#{shortId(id)} </span>)}
                        </span>
                    )}
                    {!standing && (
                        <span>
                            Revised by {supersededBy.map((id) => <span key={id} title={id}>#{shortId(id)} </span>)}
                        </span>
                    )}
                </div>
            )}
        </li>
    );
}
