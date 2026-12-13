import type { OneProjectOptions } from 'one'
import { resolveApp } from '@disposabl/kit/one'
import project from '../../disposabl.json'

export default resolveApp(project).options satisfies OneProjectOptions
