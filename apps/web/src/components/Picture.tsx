import { typePicture } from '@kgp/shared';

/** A small picture from the client's prototype on a pale blue tile. Decorative: the name always stands beside it. */
export function Picture({ of, size = 40 }: { of: string; size?: number }) {
  return <span className="pic" aria-hidden style={{ width: size, height: size, fontSize: Math.round(size * 0.52) }}>{of}</span>;
}
export const TypePicture = ({ type, size = 40 }: { type: string; size?: number }) => <Picture of={typePicture(type)} size={size} />;

/** In a table or a line of text: the picture without a tile, then the type's name. */
export const TypeName = ({ type, label }: { type: string; label: string }) => <span className="type-name"><span aria-hidden>{typePicture(type)}</span> {label}</span>;
