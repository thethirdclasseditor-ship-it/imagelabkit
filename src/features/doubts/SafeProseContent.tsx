import { Fragment, useMemo } from 'react';
import { MathContent } from '@features/cq-reader/MathContent';
import {
  parseSafeProseBlocks,
  type InlineProseToken,
} from '@lib/safeMarkdown';

interface SafeProseContentProps {
  text: string;
  className?: string;
}

function renderInlineTokens(tokens: readonly InlineProseToken[]) {
  return tokens.map((tok, idx) => {
    if (tok.kind === 'strong') {
      return (
        <strong key={idx}>
          <MathContent text={tok.value} />
        </strong>
      );
    }
    if (tok.kind === 'em') {
      return (
        <em key={idx}>
          <MathContent text={tok.value} />
        </em>
      );
    }
    if (tok.kind === 'code') {
      return (
        <code
          key={idx}
          style={{
            padding: '1px 5px',
            borderRadius: '6px',
            background: 'var(--bg-surface-soft)',
            fontSize: '0.88em',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          }}
        >
          {tok.value}
        </code>
      );
    }
    return (
      <Fragment key={idx}>
        <MathContent text={tok.value} />
      </Fragment>
    );
  });
}

export function SafeProseContent({ text, className }: SafeProseContentProps) {
  const blocks = useMemo(() => parseSafeProseBlocks(text), [text]);

  return (
    <div className={className ?? 'doubt-body-prose'}>
      {blocks.map((block, bIdx) => {
        if (block.kind === 'list') {
          return (
            <ul
              key={bIdx}
              style={{ margin: '6px 0', paddingLeft: '20px', display: 'flex', flexDirection: 'column', gap: '4px' }}
            >
              {block.items.map((itemTokens, iIdx) => (
                <li key={iIdx}>{renderInlineTokens(itemTokens)}</li>
              ))}
            </ul>
          );
        }

        return (
          <p key={bIdx} style={{ margin: bIdx === 0 ? '0' : '8px 0 0' }}>
            {renderInlineTokens(block.tokens)}
          </p>
        );
      })}
    </div>
  );
}
