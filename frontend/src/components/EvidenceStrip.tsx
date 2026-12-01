import { cleanExcerpt } from "../lib/format";

interface EvidenceStripProps {
  quote: string;
  sourceExcerpt?: string;
}

export function EvidenceStrip({ quote, sourceExcerpt }: EvidenceStripProps) {
  const cleanedQuote = cleanExcerpt(quote);
  const cleanedExcerpt = sourceExcerpt ? cleanExcerpt(sourceExcerpt) : "";
  const showExcerpt =
    cleanedExcerpt !== "" && cleanedExcerpt.toLowerCase() !== cleanedQuote.toLowerCase();

  if (!cleanedQuote && !showExcerpt) return null;

  return (
    <blockquote
      className="m-0 rounded-xl bg-[#F6F7F9] p-4 text-[14.5px] leading-[1.6] text-[#111318]"
      aria-label="Quoted from the page"
    >
      {cleanedQuote && (
        <p className="whitespace-pre-line break-words font-normal text-[#111318]">
          “{cleanedQuote}”
        </p>
      )}
      {showExcerpt && (
        <p className="mt-2 whitespace-pre-line break-words text-[13px] leading-[1.55] text-[#525866]">
          {cleanedExcerpt}
        </p>
      )}
    </blockquote>
  );
}
