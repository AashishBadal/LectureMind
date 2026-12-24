import React, { useState, useMemo } from 'react';
import StatusBadge from './StatusBadge';
import {
  Award,
  ExternalLink,
  ArrowUpDown,
  FileText,
  AlertCircle,
  Globe,
  Quote,
  Sparkles,
  CheckCircle2,
  Info
} from 'lucide-react';

export default function ComparisonDashboard({ report }) {
  const [sortBy, setSortBy] = useState('matchPercentage'); // 'matchPercentage' | 'foundCount' | 'verificationRate'
  const [selectedSiteUrl, setSelectedSiteUrl] = useState(report?.sites?.[0]?.entryUrl || '');
  const [activeTab, setActiveTab] = useState('matrix'); // 'matrix' | 'details' | 'report'

  const requirements = report?.requirements || [];
  const rawSites = report?.sites || [];
  const summary = report?.summary || {};

  const sortedSites = useMemo(() => {
    return [...rawSites].sort((a, b) => {
      if (sortBy === 'foundCount') {
        return (b.score?.foundCount || 0) - (a.score?.foundCount || 0);
      }
      if (sortBy === 'verificationRate') {
        return (b.score?.verificationRate || 0) - (a.score?.verificationRate || 0);
      }
      if ((b.score?.matchPercentage || 0) !== (a.score?.matchPercentage || 0)) {
        return (b.score?.matchPercentage || 0) - (a.score?.matchPercentage || 0);
      }
      return (b.score?.foundCount || 0) - (a.score?.foundCount || 0);
    });
  }, [rawSites, sortBy]);

  const activeSite = useMemo(() => {
    return sortedSites.find((s) => s.entryUrl === selectedSiteUrl) || sortedSites[0] || null;
  }, [sortedSites, selectedSiteUrl]);

  if (!report) return null;

  return (
    <div className="space-y-6">
      {/* Best Match Recommendation Banner */}
      {summary.bestMatchingSite && (
        <div className="rounded-2xl border border-teal-200 dark:border-teal-800/60 bg-gradient-to-br from-teal-50/80 to-white dark:from-teal-950/30 dark:to-[#141824] p-5 sm:p-6 shadow-sm">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-teal-700 dark:text-teal-300">
                <Award size={15} />
                Best Matching Website
              </div>
              <h2 className="text-xl font-bold text-gray-900 dark:text-white">
                {summary.bestMatchingSite.siteName}
              </h2>
              <a
                href={summary.bestMatchingSite.entryUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-teal-700 dark:text-teal-400 hover:underline"
              >
                {summary.bestMatchingSite.entryUrl}
                <ExternalLink size={12} />
              </a>
              <p className="text-sm text-gray-700 dark:text-gray-300 pt-1 leading-relaxed">
                {summary.bestMatchingSite.reason}
              </p>
            </div>
            <div className="shrink-0 flex flex-col items-start sm:items-end justify-center px-4 py-3 rounded-xl bg-white dark:bg-[#0e111a] border border-teal-200 dark:border-teal-800/50">
              <span className="text-[11px] uppercase tracking-wider font-semibold text-gray-500 dark:text-gray-400">
                Requirement Match
              </span>
              <span className="text-3xl font-extrabold text-teal-600 dark:text-teal-400">
                {summary.bestMatchingSite.matchPercentage}%
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Sort & View Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#141824] p-1">
          {[
            { id: 'matrix', label: 'Comparison Matrix' },
            { id: 'details', label: 'Evidence & Sources' },
            { id: 'report', label: 'AI Research Report' }
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                activeTab === tab.id
                  ? 'bg-teal-600 text-white'
                  : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <ArrowUpDown size={14} className="text-gray-400" />
          <label htmlFor="sort-sites" className="text-xs text-gray-500 dark:text-gray-400">
            Sort websites:
          </label>
          <select
            id="sort-sites"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            className="text-xs rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-[#141824] text-gray-800 dark:text-gray-200 px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-teal-500/40"
          >
            <option value="matchPercentage">Match Percentage</option>
            <option value="foundCount">Found Requirements</option>
            <option value="verificationRate">Verification Coverage</option>
          </select>
        </div>
      </div>

      {/* Website Score Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {sortedSites.map((site) => (
          <div
            key={site.entryUrl}
            onClick={() => {
              setSelectedSiteUrl(site.entryUrl);
              setActiveTab('details');
            }}
            className={`cursor-pointer rounded-2xl border p-4 transition-all bg-white dark:bg-[#141824] ${
              activeSite?.entryUrl === site.entryUrl && activeTab === 'details'
                ? 'border-teal-500 ring-2 ring-teal-500/20'
                : 'border-gray-200 dark:border-gray-800 hover:border-teal-400/70'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-gray-900 dark:text-white truncate">
                  {site.siteName || site.entryUrl}
                </h3>
                <a
                  href={site.entryUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex items-center gap-1 text-[11px] text-teal-700 dark:text-teal-400 hover:underline truncate max-w-full"
                >
                  <span className="truncate">{site.entryUrl}</span>
                  <ExternalLink size={10} className="shrink-0" />
                </a>
              </div>
              <span className="shrink-0 text-lg font-extrabold text-teal-600 dark:text-teal-400">
                {site.score?.matchPercentage ?? 0}%
              </span>
            </div>

            <div className="grid grid-cols-4 gap-1.5 mt-3 text-center">
              <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/40 py-1.5 px-1">
                <div className="text-xs font-bold text-emerald-700 dark:text-emerald-300">
                  {site.score?.foundCount ?? 0}
                </div>
                <div className="text-[10px] text-emerald-600 dark:text-emerald-400">Found</div>
              </div>
              <div className="rounded-lg bg-amber-50 dark:bg-amber-950/40 py-1.5 px-1">
                <div className="text-xs font-bold text-amber-700 dark:text-amber-300">
                  {site.score?.partialCount ?? 0}
                </div>
                <div className="text-[10px] text-amber-600 dark:text-amber-400">Partial</div>
              </div>
              <div className="rounded-lg bg-red-50 dark:bg-red-950/40 py-1.5 px-1">
                <div className="text-xs font-bold text-red-700 dark:text-red-300">
                  {site.score?.notFoundCount ?? 0}
                </div>
                <div className="text-[10px] text-red-600 dark:text-red-400">Missing</div>
              </div>
              <div className="rounded-lg bg-gray-100 dark:bg-gray-800 py-1.5 px-1">
                <div className="text-xs font-bold text-gray-700 dark:text-gray-300">
                  {site.score?.unverifiedCount ?? 0}
                </div>
                <div className="text-[10px] text-gray-500 dark:text-gray-400">Unverified</div>
              </div>
            </div>

            <div className="mt-3 pt-2.5 border-t border-gray-100 dark:border-gray-800 flex items-center justify-between text-[11px] text-gray-500 dark:text-gray-400">
              <span>{site.pagesScanned || 0} page(s) scanned</span>
              <span>{site.crawlComplete ? 'Full depth scan' : 'Partial scan (capped)'}</span>
            </div>
            {!site.accessible && site.error && (
              <p className="mt-2 text-[11px] text-red-600 dark:text-red-400 flex items-start gap-1">
                <AlertCircle size={12} className="shrink-0 mt-0.5" />
                <span>{site.error}</span>
              </p>
            )}
          </div>
        ))}
      </div>

      {/* TAB 1: Side-by-Side Comparison Matrix */}
      {activeTab === 'matrix' && (
        <div className="rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#141824] overflow-hidden shadow-sm">
          <div className="px-5 py-3.5 border-b border-gray-200 dark:border-gray-800 flex items-center justify-between">
            <h3 className="text-sm font-bold text-gray-900 dark:text-white">
              Side-by-Side Requirement Comparison
            </h3>
            <span className="text-xs text-gray-500 dark:text-gray-400">
              Click any cell to inspect evidence & source links
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-gray-50 dark:bg-[#101420] border-b border-gray-200 dark:border-gray-800">
                  <th className="py-3 px-4 text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 min-w-[220px]">
                    Requirement
                  </th>
                  {sortedSites.map((site) => (
                    <th
                      key={site.entryUrl}
                      className="py-3 px-4 text-xs font-semibold text-gray-800 dark:text-gray-200 min-w-[160px]"
                    >
                      <div className="truncate max-w-[200px]" title={site.siteName}>
                        {site.siteName}
                      </div>
                      <div className="text-[11px] font-normal text-teal-600 dark:text-teal-400">
                        {site.score?.matchPercentage ?? 0}% match
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {requirements.map((req) => (
                  <tr key={req} className="hover:bg-gray-50/60 dark:hover:bg-[#181e2e]/50">
                    <td className="py-3.5 px-4 text-xs sm:text-sm font-medium text-gray-900 dark:text-gray-100">
                      {req}
                    </td>
                    {sortedSites.map((site) => {
                      const match = site.matches?.find((m) => m.requirement === req);
                      return (
                        <td key={site.entryUrl} className="py-3.5 px-4">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedSiteUrl(site.entryUrl);
                              setActiveTab('details');
                            }}
                            className="text-left group"
                            title={match?.extractedInfo || match?.aiInterpretation || 'View evidence'}
                          >
                            <StatusBadge status={match?.status || 'UNABLE_TO_VERIFY'} compact />
                            {match?.extractedInfo && (
                              <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-1 line-clamp-2 group-hover:text-gray-800 dark:group-hover:text-gray-200">
                                {match.extractedInfo}
                              </p>
                            )}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: Detailed Website Analysis & Evidence */}
      {activeTab === 'details' && activeSite && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {sortedSites.map((site) => (
              <button
                key={site.entryUrl}
                type="button"
                onClick={() => setSelectedSiteUrl(site.entryUrl)}
                className={`px-3.5 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                  activeSite.entryUrl === site.entryUrl
                    ? 'bg-teal-600 text-white border-teal-600'
                    : 'bg-white dark:bg-[#141824] text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-800 hover:border-teal-500'
                }`}
              >
                {site.siteName} ({site.score?.matchPercentage ?? 0}%)
              </button>
            ))}
          </div>

          <div className="rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#141824] p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-gray-200 dark:border-gray-800">
              <div>
                <h3 className="text-base font-bold text-gray-900 dark:text-white">{activeSite.siteName}</h3>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                  {activeSite.score?.scoreExplanation}
                </p>
              </div>
              <a
                href={activeSite.entryUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 dark:text-teal-400 hover:underline"
              >
                Visit website <ExternalLink size={12} />
              </a>
            </div>

            {/* Requirement Evidence Cards */}
            <div className="space-y-3">
              {activeSite.matches?.map((item, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-[#0e111a] p-4 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold text-gray-900 dark:text-white">
                      {item.requirement}
                    </h4>
                    <StatusBadge status={item.status} />
                  </div>

                  {item.statedFact && (
                    <div className="text-xs text-gray-700 dark:text-gray-300">
                      <span className="font-semibold text-gray-900 dark:text-gray-100">
                        Stated on website:{' '}
                      </span>
                      {item.statedFact}
                    </div>
                  )}

                  {item.aiInterpretation && (
                    <div className="text-xs text-gray-600 dark:text-gray-400 flex items-start gap-1.5">
                      <Sparkles size={13} className="text-teal-600 dark:text-teal-400 shrink-0 mt-0.5" />
                      <span>
                        <strong className="text-gray-800 dark:text-gray-200">AI Interpretation: </strong>
                        {item.aiInterpretation}
                      </span>
                    </div>
                  )}

                  {item.quote && (
                    <blockquote className="text-xs italic text-gray-600 dark:text-gray-400 border-l-2 border-teal-500 pl-3 py-0.5 flex items-start gap-1.5">
                      <Quote size={12} className="shrink-0 mt-0.5 text-teal-600" />
                      <span>"{item.quote}"</span>
                    </blockquote>
                  )}

                  {item.sourceUrl && (
                    <div className="pt-1 flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="text-gray-500 dark:text-gray-400">Source:</span>
                      <a
                        href={item.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-teal-700 dark:text-teal-400 hover:underline font-medium"
                      >
                        <span>{item.pageTitle || item.sourceUrl}</span>
                        <ExternalLink size={10} />
                      </a>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Pages Scanned List */}
            {activeSite.pages?.length > 0 && (
              <div className="pt-3 border-t border-gray-200 dark:border-gray-800">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-2 flex items-center gap-1.5">
                  <Globe size={12} />
                  Scanned Pages ({activeSite.pages.length})
                </h4>
                <div className="flex flex-wrap gap-1.5">
                  {activeSite.pages.map((p) => (
                    <a
                      key={p.url}
                      href={p.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-[#101420] text-gray-700 dark:text-gray-300 hover:border-teal-500"
                    >
                      <span className="uppercase text-[9px] font-bold text-teal-600 dark:text-teal-400">
                        {p.contentType}
                      </span>
                      <span className="truncate max-w-[220px]">{p.title || p.url}</span>
                      <ExternalLink size={10} />
                    </a>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Structured AI Research Summary Report */}
      {activeTab === 'report' && (
        <div className="rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-[#141824] p-5 sm:p-6 space-y-5 shadow-sm">
          <div className="flex items-center gap-2 pb-3 border-b border-gray-200 dark:border-gray-800">
            <FileText size={18} className="text-teal-600 dark:text-teal-400" />
            <h3 className="text-base font-bold text-gray-900 dark:text-white">
              AI Research Summary & Recommendation Report
            </h3>
          </div>

          <div className="space-y-4 text-sm text-gray-700 dark:text-gray-300 leading-relaxed">
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-1">
                1. Research Goal
              </h4>
              <p>{summary.goalSummary}</p>
            </div>

            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-1">
                2. Comparison Overview
              </h4>
              <p>{summary.comparisonOverview}</p>
            </div>

            {summary.keyDifferences?.length > 0 && (
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-500 dark:text-gray-400 mb-1.5">
                  3. Key Differences Between Websites
                </h4>
                <ul className="list-disc pl-5 space-y-1">
                  {summary.keyDifferences.map((diff, i) => (
                    <li key={i}>{diff}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/50 dark:bg-emerald-950/20 p-3.5">
                <h5 className="text-xs font-bold text-emerald-800 dark:text-emerald-300 mb-1.5 flex items-center gap-1">
                  <CheckCircle2 size={13} /> Found Requirements
                </h5>
                {summary.foundSummary?.length ? (
                  <ul className="text-xs space-y-1">
                    {summary.foundSummary.map((item, i) => (
                      <li key={i}>
                        <strong>{item.requirement}:</strong> {item.sites.join(', ')}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-gray-500">None fully found.</p>
                )}
              </div>

              <div className="rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/50 dark:bg-amber-950/20 p-3.5">
                <h5 className="text-xs font-bold text-amber-800 dark:text-amber-300 mb-1.5 flex items-center gap-1">
                  <Info size={13} /> Partially Found / Unverified
                </h5>
                {summary.partialSummary?.length || summary.unverifiedSummary?.length ? (
                  <ul className="text-xs space-y-1">
                    {summary.partialSummary?.map((item, i) => (
                      <li key={`p-${i}`}>
                        <strong>{item.requirement} (Partial):</strong> {item.sites.join(', ')}
                      </li>
                    ))}
                    {summary.unverifiedSummary?.map((item, i) => (
                      <li key={`u-${i}`}>
                        <strong>{item.requirement} (Unverified):</strong> {item.sites.join(', ')}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-gray-500">All requirements were clearly resolved.</p>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-teal-200 dark:border-teal-800/60 bg-teal-50/60 dark:bg-teal-950/20 p-4">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-teal-800 dark:text-teal-300 mb-1">
                AI Recommendation
              </h4>
              <p className="text-sm text-gray-800 dark:text-gray-200">{summary.recommendation}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
