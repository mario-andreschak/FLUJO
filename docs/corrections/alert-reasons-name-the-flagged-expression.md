# A code scanning alert is called fixed or explained only after reading the exact expression the scan flags

Alert #507 in the Fleet listener was explained from its line twice: #1989
called it fixed and #1992 wrote a reason about answer header names, while every
scan flagged `answer.statusCode ?? 502` on that line, the status code passed to
`writeHead`. Before saying an alert is fixed or a false alarm, read the flagged
columns (`most_recent_instance.location` of the alert, or the analysis SARIF
with its data path) and quote that expression in the written reason. A pull
request scan shows only alerts on the lines it changed, so it cannot prove an
alert on an unchanged line is fixed.

Prose: which expression a rule means, and whether it can be abused, needs a
person to read the scan and the code together.
