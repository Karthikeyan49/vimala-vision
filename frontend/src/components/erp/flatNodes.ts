import { Children, Fragment, cloneElement, isValidElement, type ElementType, type ReactElement, type ReactNode } from "react";

/**
 * The children of a page as one flat list: fragments are opened and empty ones dropped. Each keeps a key made of its
 * place, so a part that comes or goes (a warning, a tab) does not make React draw its neighbours again.
 */
export function flatNodes(nodes: ReactNode, path = ""): ReactNode[] {
  return Children.toArray(nodes).flatMap((n, i) => {
    if (!isValidElement(n)) return [n];
    const key = `${path}${n.key ?? i}`;
    return n.type === Fragment ? flatNodes((n.props as { children?: ReactNode }).children, `${key}/`) : [cloneElement(n, { key })];
  });
}

/** Is this node one of these components (or tags)? */
export const isA = <P = Record<string, unknown>>(n: ReactNode, ...types: ElementType[]): n is ReactElement<P> => isValidElement(n) && types.includes(n.type as ElementType);
/** A plain tag written on the page: a note, a strip, a box of its own. */
export const isTag = (n: ReactNode) => isValidElement(n) && typeof n.type === "string";
