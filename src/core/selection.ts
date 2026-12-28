/**
 * 勾选状态只对当前筛选结果有意义。筛选条件或搜索变化后，把已经
 * 不可见的客户从选区里移除，避免出现「看不见却一直被选中」的状态。
 */
export function pruneSelection(
	selected: Iterable<string>,
	allowed: Iterable<string>,
): Set<string> {
	const allowedSet = new Set(allowed);
	const next = new Set<string>();
	for (const path of selected) {
		if (allowedSet.has(path)) next.add(path);
	}
	return next;
}

export interface RangeSelectionAction {
	/** 区间内可勾选的行键（按当前可见顺序，含首尾）。 */
	keys: string[];
	/** true = 整段设为选中；false = 整段取消勾选。 */
	select: boolean;
}

/**
 * Shift+点击的区间选择：以 anchor 为起点、target 为终点，在「当前可勾选键」
 * 顺序里取闭区间（不可勾选的行天然被跳过）。整段本来都已选中时返回取消，
 * 否则整段选中——这样再 Shift+点一次就能撤销刚选中的区间。
 * anchor 或 target 不在当前列表里（筛选/排序/翻页、anchor 行已无有效联系人）
 * 返回 null，调用方按普通点击处理。
 */
export function rangeSelectionAction(
	selectableKeys: readonly string[],
	selected: ReadonlySet<string>,
	anchorKey: string,
	targetKey: string,
): RangeSelectionAction | null {
	const anchorIndex = selectableKeys.indexOf(anchorKey);
	const targetIndex = selectableKeys.indexOf(targetKey);
	if (anchorIndex < 0 || targetIndex < 0) return null;
	const start = Math.min(anchorIndex, targetIndex);
	const end = Math.max(anchorIndex, targetIndex);
	const keys = selectableKeys.slice(start, end + 1);
	const allSelected = keys.every((key) => selected.has(key));
	return { keys, select: !allSelected };
}

export interface SelectionSummary {
	checked: boolean;
	indeterminate: boolean;
	selectedCount: number;
}

/**
 * 「全选」复选框的状态：只统计当前可见行。
 * 表格勾选后原地更新时复用它，避免为了刷新表头再整表重绘。
 */
export function selectionSummary(
	visibleKeys: Iterable<string>,
	selected: ReadonlySet<string>,
): SelectionSummary {
	const keys = [...visibleKeys];
	let selectedCount = 0;
	for (const key of keys) {
		if (selected.has(key)) selectedCount++;
	}
	return {
		checked: keys.length > 0 && selectedCount === keys.length,
		indeterminate: selectedCount > 0 && selectedCount < keys.length,
		selectedCount,
	};
}
