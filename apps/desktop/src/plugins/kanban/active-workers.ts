/**
 * The kanban plugin's answer to core's `kanban.workers` area: running workers
 * across every board for the status-bar Agents button and the Agents panel.
 * Core owns the polling (one shared, visibility-aware poller); this module only
 * supplies the reads over the plugin's REST door and the "open this card" hop.
 */

import { host, type KanbanWorkersSource } from '@hermes/plugin-sdk'

import { $boardSlug, fetchActiveWorkers, fetchBoards } from './api'
import { $openTaskRequest } from './ui'

export const kanbanWorkersSource: KanbanWorkersSource = {
  active: async board => (await fetchActiveWorkers(board)).workers ?? [],
  boards: async () =>
    (await fetchBoards()).boards.map(board => ({
      name: board.name,
      running: board.counts?.running ?? 0,
      slug: board.slug
    })),
  open: (board, taskId) => {
    // Board first: the drawer's task read is scoped by the selected board.
    $boardSlug.set(board)
    $openTaskRequest.set(taskId)
    host.navigate('/kanban')
  }
}
