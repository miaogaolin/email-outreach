/**
 * 工作台属性列的选择状态：显示的属性按表格列顺序排列，隐藏的按属性列表原顺序排列。
 *
 * 纯逻辑放在 core，方便单测；Obsidian 层只负责把这里的状态渲染成可拖拽的菜单。
 */
export interface ColumnPreferenceLike {
	key: string;
	visible: boolean;
	width?: number;
}

export interface ColumnPickerState {
	shown: ColumnPreferenceLike[];
	hidden: ColumnPreferenceLike[];
}

function uniqueKeys(keys: string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	for (const key of keys) {
		if (typeof key !== "string" || seen.has(key)) continue;
		seen.add(key);
		result.push(key);
	}
	return result;
}

function makeEntry(
	key: string,
	visible: boolean,
	previous: ColumnPreferenceLike | undefined,
): ColumnPreferenceLike {
	const entry: ColumnPreferenceLike = { key, visible };
	if (previous && typeof previous.width === "number") {
		entry.width = previous.width;
	}
	return entry;
}

/**
 * 把设置里的偏好解析成面板状态。
 * `current === null` 表示用户还没自定义过：沿用默认属性列。
 */
export function resolveColumnPickerState(
	allKeys: string[],
	current: ColumnPreferenceLike[] | null,
	defaultKeys: string[],
): ColumnPickerState {
	const keys = uniqueKeys(allKeys);
	const allowed = new Set(keys);
	const previousByKey = new Map<string, ColumnPreferenceLike>();
	for (const item of current ?? []) {
		if (!item || typeof item.key !== "string") continue;
		if (!previousByKey.has(item.key)) previousByKey.set(item.key, item);
	}

	const shownKeys: string[] = [];
	const seen = new Set<string>();
	const sourceKeys =
		current === null
			? defaultKeys.filter((key) => allowed.has(key))
			: current
					.filter(
						(item): item is ColumnPreferenceLike =>
							Boolean(item) &&
							typeof item.key === "string" &&
							Boolean(item.visible) &&
							allowed.has(item.key),
					)
					.map((item) => item.key);
	for (const key of sourceKeys) {
		if (seen.has(key)) continue;
		seen.add(key);
		shownKeys.push(key);
	}

	return {
		shown: shownKeys.map((key) =>
			makeEntry(key, true, previousByKey.get(key)),
		),
		hidden: keys
			.filter((key) => !seen.has(key))
			.map((key) => makeEntry(key, false, previousByKey.get(key))),
	};
}

/** 勾选一个属性时放到最前面（表格第一列），取消勾选时从显示列移除。 */
export function toggleColumnInState(
	state: ColumnPickerState,
	allKeys: string[],
	key: string,
	visible: boolean,
): ColumnPickerState {
	const keys = uniqueKeys(allKeys);
	if (!keys.includes(key)) return state;
	const previousByKey = new Map<string, ColumnPreferenceLike>();
	for (const item of [...state.shown, ...state.hidden]) {
		if (!previousByKey.has(item.key)) previousByKey.set(item.key, item);
	}
	const entry = makeEntry(key, visible, previousByKey.get(key));

	if (visible) {
		return {
			shown: [entry, ...state.shown.filter((item) => item.key !== key)],
			hidden: state.hidden.filter((item) => item.key !== key),
		};
	}

	const hiddenByKey = new Map<string, ColumnPreferenceLike>();
	for (const item of state.hidden) {
		if (item.key !== key) hiddenByKey.set(item.key, item);
	}
	hiddenByKey.set(key, entry);
	const hidden: ColumnPreferenceLike[] = [];
	for (const orderedKey of keys) {
		const item = hiddenByKey.get(orderedKey);
		if (item) {
			hidden.push(item);
			hiddenByKey.delete(orderedKey);
		}
	}
	// 兜底：状态里出现但 allKeys 里没有的键不丢。
	hidden.push(...hiddenByKey.values());

	return {
		shown: state.shown.filter((item) => item.key !== key),
		hidden,
	};
}

/** 拖拽排序后按完整顺序重排显示列；未出现在 orderedKeys 里的列保留在末尾。 */
export function reorderShownColumns(
	state: ColumnPickerState,
	orderedKeys: string[],
): ColumnPickerState {
	const byKey = new Map(state.shown.map((item) => [item.key, item]));
	const seen = new Set<string>();
	const shown: ColumnPreferenceLike[] = [];
	for (const key of orderedKeys) {
		const item = byKey.get(key);
		if (!item || seen.has(key)) continue;
		seen.add(key);
		shown.push(item);
	}
	for (const item of state.shown) {
		if (seen.has(item.key)) continue;
		shown.push(item);
	}
	return { ...state, shown };
}

/** 转回设置里保存的数组（显示列在前、隐藏列在后）。 */
export function columnPreferencesFromState(
	state: ColumnPickerState,
): ColumnPreferenceLike[] {
	return [
		...state.shown.map((item) => ({ ...item, visible: true })),
		...state.hidden.map((item) => ({ ...item, visible: false })),
	];
}
