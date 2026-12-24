const plain = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

export const isSamePath = (left: string, right: string): boolean => plain(left) === plain(right);
