import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ChatMarkdown } from '../src/components/ChatMarkdown';

describe('ChatMarkdown', () => {
  it.each(['videos/demo.mp4', '/repo/videos/demo.mp4', 'file:///repo/videos/demo.mp4', 'sandbox:/repo/videos/demo.mp4'])('opens local media link %s in a new tab', source => {
    const { getByRole } = render(<ChatMarkdown content={`[Play video](${source})`} workspacePath="/repo" />);
    const link = getByRole('link', { name: 'Play video' });
    expect(link).toHaveAttribute('href', '/api/directories/asset?path=%2Frepo%2Fvideos%2Fdemo.mp4');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('rewrites a bare URL on the dashboard origin into a playable media link', () => {
    const { getByRole } = render(<ChatMarkdown content={`${window.location.origin}/home/user/videos/demo.mp4`} workspacePath="/home/user/project" />);
    expect(getByRole('link')).toHaveAttribute('href', '/api/directories/asset?path=%2Fhome%2Fuser%2Fvideos%2Fdemo.mp4');
  });

  it('makes inline media paths clickable but leaves fenced source code alone', () => {
    const { getByRole, container } = render(<ChatMarkdown content={'`videos/demo.mp4`\n\n```sh\nvideos/other.mp4\n```\n\n```\nvideos/plain.mp4\n```'} workspacePath="/repo" />);
    expect(getByRole('link')).toHaveAttribute('href', '/api/directories/asset?path=%2Frepo%2Fvideos%2Fdemo.mp4');
    expect(container.querySelector('pre a')).toBeNull();
  });

  it('preserves external links and still filters unsafe URL schemes', () => {
    const { getByRole, getByText } = render(<ChatMarkdown content={'[Remote](https://example.com/demo.mp4) [Unsafe](javascript:alert) [Other](vbscript:notes.md)'} workspacePath="/repo" />);
    expect(getByRole('link', { name: 'Remote' })).toHaveAttribute('href', 'https://example.com/demo.mp4');
    expect(getByText('Unsafe')).toHaveAttribute('href', '');
    expect(getByText('Other')).toHaveAttribute('href', '');
  });

  it('renders inline and display math with KaTeX', () => {
    const { container } = render(
      <ChatMarkdown
        content={'Inline $E = mc^2$.\n\n$$\n\\int_0^1 x^2 dx\n$$'}
        workspacePath="/tmp/project"
      />,
    );

    expect(container.querySelectorAll('.katex')).toHaveLength(2);
    expect(container.querySelector('.katex-display')).toBeInTheDocument();
  });

  it('does not produce KaTeX elements for plain text without math', () => {
    const { container } = render(
      <ChatMarkdown content="No math here, just plain text." workspacePath="/tmp/project" />,
    );

    expect(container.querySelector('.katex')).toBeNull();
  });

  it('renders bold markdown as <strong>', () => {
    const { container } = render(
      <ChatMarkdown content="**bold text**" workspacePath="/tmp/project" />,
    );

    const strong = container.querySelector('strong');
    expect(strong).not.toBeNull();
    expect(strong!.textContent).toBe('bold text');
  });

  it('renders inline code as <code>', () => {
    const { container } = render(
      <ChatMarkdown content="`some code`" workspacePath="/tmp/project" />,
    );

    const code = container.querySelector('code');
    expect(code).not.toBeNull();
    expect(code!.textContent).toBe('some code');
  });

  it('continues to render GitHub-flavored Markdown', () => {
    const { getByRole } = render(
      <ChatMarkdown content={'| A | B |\n| - | - |\n| 1 | 2 |'} workspacePath="/tmp/project" />,
    );

    expect(getByRole('table')).toBeInTheDocument();
  });

  it('opens Markdown links in the workspace file browser', () => {
    const onOpenMarkdownFile = vi.fn();
    const { getByRole } = render(
      <ChatMarkdown
        content="[README](/repo/README.md)"
        workspacePath="/tmp/worktree"
        configuredRoot="/repo"
        onOpenMarkdownFile={onOpenMarkdownFile}
      />,
    );

    fireEvent.click(getByRole('link', { name: 'README' }));
    expect(onOpenMarkdownFile).toHaveBeenCalledWith('/tmp/worktree/README.md');
  });

  it('opens inline Markdown file references from the keyboard', () => {
    const onOpenMarkdownFile = vi.fn();
    const { getByRole } = render(
      <ChatMarkdown
        content="`docs/guide.md`"
        workspacePath="/tmp/worktree"
        onOpenMarkdownFile={onOpenMarkdownFile}
      />,
    );

    fireEvent.keyDown(getByRole('link'), { key: 'Enter' });
    expect(onOpenMarkdownFile).toHaveBeenCalledWith('/tmp/worktree/docs/guide.md');
  });
});
