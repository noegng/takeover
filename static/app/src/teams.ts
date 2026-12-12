export const owners: Record<string, [string,string]> = {
  'group-coordinator':['Group Coordinator', 'Group membership and saved offsets on the broker'],
  streams:['Streams', 'Processing tasks and data pipelines'],
  clients:['Clients', 'Producer, consumer and admin libraries'],
};
export function teamName(value: string) {
  return owners[value]?.[0] ?? value;
}

