// Renders an answer: Markdown with tables, code with a Copy button, and maths.
// Raw HTML is never rendered, and images are shown as links instead of being
// loaded: an answer must not be able to make the browser contact another site.
import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import 'katex/dist/katex.min.css';
import 'highlight.js/styles/github.css';
import copyText from './copyText';
import AnswerTable from './AnswerTable';
import { TableOwner } from './tableSort';
import css from './chat.module.css';

const REMARK = [remarkGfm, remarkMath];
const REHYPE = [[rehypeKatex, { strict: 'ignore', throwOnError: false }], rehypeHighlight];

// Models also write maths as \( \) and \[ \]. Convert them, but not in code.
function normaliseMaths(text) {
  return text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g).map((part, i) => (i % 2 ? part : part
    .replace(/\\\[([\s\S]*?)\\\]/g, (m, x) => `\n$$\n${x.trim()}\n$$\n`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (m, x) => `$${x.trim()}$`))).join('');
}

function CodeBlock({ children }) {
  const ref = React.useRef(null);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (await copyText(ref.current ? ref.current.innerText : '')) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };
  return (
    <div className={css.codeBlock}>
      <button type="button" className={`mff-btn mff-btn-small ${css.codeCopy}`} onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
      <pre ref={ref}>{children}</pre>
    </div>
  );
}

const COMPONENTS = {
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  a: ({ href, children }) => <a href={href} rel="noreferrer nofollow">{children}</a>,
  img: ({ src, alt }) => <a href={src} rel="noreferrer nofollow">[image: {alt || src}]</a>,
  table: ({ node, children }) => <AnswerTable node={node}>{children}</AnswerTable>,
  // A task list's box is a mark, not a form field: it cannot be ticked here (the choices under the answer can be clicked)
  input: ({ type, checked }) => (type === 'checkbox' ? <span aria-hidden="true">{checked ? '☑ ' : '☐ '}</span> : null)
};

function Markdown({ text, id = '' }) {
  return (
    <TableOwner.Provider value={id}>
    <div className={css.markdown}>
      <ReactMarkdown remarkPlugins={REMARK} rehypePlugins={REHYPE} components={COMPONENTS}>
        {normaliseMaths(text)}
      </ReactMarkdown>
    </div>
    </TableOwner.Provider>
  );
}

export default React.memo(Markdown);
