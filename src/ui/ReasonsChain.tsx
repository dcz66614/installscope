// P044-T010: reasons chain (PROJECT_BOOK.md §8.1).
//
// Shows, in order: each hit rule (rule ID, message, evidence paths),
// then the UNKNOWN causes (unknownReasons) with the minimum extra
// information each one asks for. installscope.report/v1 carries no
// separate "excluded rules" field, so excluded rules are not invented
// here — the unknown causes are the auditable record of what blocked
// determination.

import type { ReactElement } from "react";
import type { InstallScopeReportV1 } from "../domain/types.js";

export function ReasonsChain(props: {
  report: InstallScopeReportV1;
}): ReactElement {
  const { report } = props;
  return (
    <section aria-labelledby="reasons-heading" className="panel reasons">
      <h2 id="reasons-heading">Reasons chain</h2>
      {report.reasons.length === 0 ? (
        <p>No derivation rules were recorded for this report.</p>
      ) : (
        <ol className="reasons-list">
          {report.reasons.map((reason, index) => (
            <li key={`${reason.ruleId}-${index}`} className="reason-item">
              <span className="reason-index">{index + 1}</span>
              <span className="reason-rule-id">
                <code>{reason.ruleId}</code>
              </span>
              <span className="reason-message">{reason.message}</span>
              {reason.evidencePaths.length > 0 ? (
                <span className="reason-evidence">
                  Evidence:{" "}
                  {reason.evidencePaths.map((p) => (
                    <code key={p}>{p}</code>
                  ))}
                </span>
              ) : (
                <span className="reason-evidence">
                  Evidence: none recorded
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
      <h3>Unknown causes</h3>
      {report.unknownReasons.length === 0 ? (
        <p>
          None — the install target was determined. No additional
          information is needed.
        </p>
      ) : (
        <ul className="unknown-list">
          {report.unknownReasons.map((cause, index) => (
            <li key={index} className="unknown-item">
              <span className="status-label status-label--unknown">
                ? UNKNOWN
              </span>{" "}
              {cause}
            </li>
          ))}
        </ul>
      )}
      {report.assumptions.length > 0 && (
        <>
          <h3>Assumptions</h3>
          <ul className="assumptions-list">
            {report.assumptions.map((a, index) => (
              <li key={index}>{a}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
