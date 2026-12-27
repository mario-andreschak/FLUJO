import type { useI18n } from '@/frontend/contexts/I18nContext';
import type { Connection } from '@/shared/types/model/connection';
import { nameOfModel } from './modelOrder';

type Words = Pick<ReturnType<typeof useI18n>, 't'>;

/** The second line of a row: whose plan or key it uses, or where it runs. */
export function connectionLine(connection: Connection, { t }: Words): string {
  switch (connection.kind) {
    case 'order':
      if (!connection.first) return t('aiModels.line.orderEmpty');
      return connection.then
        ? t('aiModels.line.order', { first: nameOfModel(connection.first), then: nameOfModel(connection.then) })
        : t('aiModels.line.orderOne', { first: nameOfModel(connection.first) });
    case 'machine': {
      const { name, payment } = connection;
      if (!name) return t('aiModels.line.otherMachine');
      return payment ? t(`aiModels.line.there.${payment}`, { name }) : t('aiModels.line.machine', { name });
    }
    case 'agent': return t('models.outside.provider');
    case 'here': return t('aiModels.line.here');
    case 'ownServer': return t('aiModels.line.machine', { name: connection.name });
    case 'cloud': return t('aiModels.line.cloud', { name: connection.name });
    case 'plan': return t(`aiModels.line.plan.${connection.plan}`);
    case 'key': return t('aiModels.line.key', { service: connection.service });
  }
}
