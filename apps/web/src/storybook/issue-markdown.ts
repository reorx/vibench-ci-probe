import { expect, userEvent, waitFor, within } from 'storybook/test';

const DESCRIPTION = '先看[设计稿](https://example.com/design)和[计划](kb/plans/search.md)。\n\n**完成标准**\n\n- 标题能搜到\n- `#编号` 能搜到';
const COMMENT = '**先做标题**\n\n- 评论以后再说';

/** In the Deck's drawer and in the Issue dialog: the words are drawn, a click on them edits their source. */
export async function readsAndEditsMarkdown(detail: HTMLElement) {
  const shown = within(detail);
  const source = () => shown.queryByRole('textbox', { name: '描述' });
  await userEvent.click(await shown.findByRole('button', { name: '编辑描述' }));
  await userEvent.clear(source()!);
  await userEvent.click(source()!);
  await userEvent.paste(DESCRIPTION);
  await userEvent.click(shown.getByRole('button', { name: '保存' }));

  const heading = await shown.findByText('完成标准');
  expect(source()).toBeNull();
  expect(heading.tagName).toBe('STRONG');
  expect(shown.getByText('标题能搜到').tagName).toBe('LI');

  const link = shown.getByRole('link', { name: '设计稿' });
  link.addEventListener('click', (event) => event.preventDefault());
  await userEvent.click(link);
  expect(source()).toBeNull();
  // A path of the repository opens nothing: it says why.
  await userEvent.click(shown.getByRole('button', { name: '计划' }));
  expect(source()).toBeNull();

  await userEvent.click(heading);
  expect(source()).toHaveValue(DESCRIPTION);
  expect(source()).toHaveFocus();
  await userEvent.click(shown.getByRole('button', { name: '取消' }));
  await waitFor(() => expect(source()).toBeNull());

  await userEvent.click(shown.getByRole('textbox', { name: '写评论' }));
  await userEvent.paste(COMMENT);
  await userEvent.keyboard('{Enter}');
  const comment = await shown.findByText('先做标题');
  expect(comment.tagName).toBe('STRONG');
  expect(Number(getComputedStyle(comment).fontWeight)).toBeGreaterThan(500);
  expect(shown.getByText('评论以后再说').tagName).toBe('LI');
}
