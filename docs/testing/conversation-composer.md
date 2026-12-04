# 主对话输入框与页头回归

本地场景：`tests/visual-harness.html?scenario=conversation-steering&case=composer-height-qa&model-picker=rich&instruction-flow=1`。使用合成消息与任务数据，不调用本机模型。

1. 空输入或一行文本高度为 38px；输入三行增长至 86px。删除为一行、清空、发送后均收缩回 38px。
2. 输入 18 行，文本区高度最多 144px，内部出现滚动；页面根节点不滚动，底部发送按钮保持可见。
3. Shift+Enter 插入换行并增高，Enter 使用 fixture 发送后清空。不要为此检查发送真实模型请求。
4. 同一段自动换行的文本在宽窗口和 840×640 窗口间切换，输入框根据实际宽度重新计算高度，无需再次输入。明暗主题下均保持工具栏单行和内部滚动。
5. 页头右上角仅保留操作引导与摘要入口，不再重复展示主助手型号。底部合并入口仍显示模型和 effort，消息中的历史模型归属保持可读。

验收截图及 DOM 测量：`output/verification/composer-height-1.1.39/`。本轮实测空框 38px、三行 86px、长文本上限 144px；同一自动换行段落随窗口变窄从 62px 增至 86px。
