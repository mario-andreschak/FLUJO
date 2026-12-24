import { Table, TableBody, TableCell, TableRow, Typography } from '@mui/material';
import { Section } from '@/frontend/components/ui';

export interface BreakdownProps {
  title: string;
  description?: string;
  rows: ReadonlyArray<{ label: string; values: readonly string[] }>;
  empty: string;
}

/** A few words with their numbers. */
export default function Breakdown({ title, description, rows, empty }: BreakdownProps) {
  return (
    <Section title={title} description={description}>
      {rows.length === 0 ? <Typography color="textSecondary">{empty}</Typography> : (
        <Table aria-label={title}>
          <TableBody>
            {rows.map(({ label, values }) => (
              <TableRow key={label}>
                <TableCell component="th" scope="row" sx={{ px: 0, py: 1, color: 'text.primary', fontWeight: 'fontWeightRegular', overflowWrap: 'anywhere' }}>{label}</TableCell>
                {values.map((value, index) => (
                  <TableCell key={index} align="right" sx={{ pl: 1, pr: 0, py: 1, fontVariantNumeric: 'tabular-nums' }}>{value}</TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}
