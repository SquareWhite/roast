// The changed files of a `roast diff` as a tree, for the diff view's Files
// panel, and the order it lists them in (the page draws the files in the
// same order, and the Threads list groups by file in it too).
//
// Adapted from Plannotator (https://github.com/backnotprop/plannotator):
// packages/ui/utils/diffFileTree.ts (`buildDiffFileTree`: folders before
// files, each sorted by name; a folder holding one folder merges into it;
// a single root folder of files is unwrapped; `getVisualFileOrder`). Cut
// down: no folder counts, no ancestor or folder-path helpers.
// Licence: MIT OR Apache-2.0.

export interface TreeFile {
  path: string;
}

export interface TreeNode {
  type: "file" | "folder";
  /** The file name, or the (possibly merged) folder segment(s). */
  name: string;
  /** A file's own path; a folder's full path. */
  path: string;
  depth: number;
  /** Files: its index in the input. */
  fileIndex?: number;
  children?: TreeNode[];
}

interface Trie {
  children: Map<string, Trie>;
  file?: number;
}

function trie(files: readonly TreeFile[]): Trie {
  const root: Trie = { children: new Map() };
  files.forEach((f, i) => {
    const parts = f.path.split("/").filter(Boolean);
    let at = root;
    for (const dir of parts.slice(0, -1)) {
      if (!at.children.has(dir)) at.children.set(dir, { children: new Map() });
      at = at.children.get(dir)!;
    }
    at.children.set(parts[parts.length - 1] ?? f.path, { children: new Map(), file: i });
  });
  return root;
}

function nodes(t: Trie, parent: string, depth: number, files: readonly TreeFile[]): TreeNode[] {
  const folders: TreeNode[] = [];
  const leaves: TreeNode[] = [];
  for (const [name, child] of t.children) {
    const path = parent ? `${parent}/${name}` : name;
    if (child.file !== undefined) leaves.push({ type: "file", name, path: files[child.file]!.path, depth, fileIndex: child.file });
    else folders.push({ type: "folder", name, path, depth, children: nodes(child, path, depth + 1, files) });
  }
  const byName = (a: TreeNode, b: TreeNode) => a.name.localeCompare(b.name);
  return [...folders.sort(byName), ...leaves.sort(byName)];
}

function setDepth(list: TreeNode[], depth: number): TreeNode[] {
  return list.map((n) => ({ ...n, depth, children: n.children ? setDepth(n.children, depth + 1) : undefined }));
}

function merge(list: TreeNode[]): TreeNode[] {
  return list.map((node) => {
    if (node.type !== "folder" || !node.children) return node;
    let at = node;
    while (at.children?.length === 1 && at.children[0]!.type === "folder") {
      const only = at.children[0]!;
      at = { ...only, name: `${at.name}/${only.name}`, depth: node.depth };
    }
    return { ...at, children: at.children ? merge(setDepth(at.children, node.depth + 1)) : undefined };
  });
}

/** The files as a tree: folders first, then files, each by name; single-folder chains merged. */
export function fileTree(files: readonly TreeFile[]): TreeNode[] {
  if (files.length === 0) return [];
  const tree = merge(nodes(trie(files), "", 0, files));
  // One root folder holding only files: list the files at the root.
  const only = tree.length === 1 ? tree[0]! : null;
  if (only?.type === "folder" && only.children?.every((c) => c.type === "file")) return setDepth(only.children, 0);
  return tree;
}

/** File indices in the order the tree lists them. */
export function treeOrder(tree: readonly TreeNode[]): number[] {
  const out: number[] = [];
  for (const n of tree) {
    if (n.type === "file" && n.fileIndex !== undefined) out.push(n.fileIndex);
    else if (n.children) out.push(...treeOrder(n.children));
  }
  return out;
}

/** The files in the tree's order. */
export function inTreeOrder<F extends TreeFile>(files: readonly F[]): F[] {
  return treeOrder(fileTree(files)).map((i) => files[i]!);
}

/** The tree as rows to draw, depth first (folders always open). */
export function treeRows(tree: readonly TreeNode[]): TreeNode[] {
  const out: TreeNode[] = [];
  for (const n of tree) {
    out.push(n);
    if (n.children) out.push(...treeRows(n.children));
  }
  return out;
}
