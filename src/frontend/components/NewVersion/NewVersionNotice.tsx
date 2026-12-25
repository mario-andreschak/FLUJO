"use client";

import React from 'react';
import { NewVersionLine } from './NewVersionLine';
import { useVersionNews } from './useVersionNews';

/** For the start page. It says nothing while there is nothing to say, or the person chose "Later". */
export default function NewVersionNotice() {
  const { reading: { value: news }, ...doings } = useVersionNews();
  if (!news || !(news.renewal || news.problem || (news.saysNew && news.newest && !news.isLater))) return null;
  return <NewVersionLine {...doings} news={news} isNotice />;
}
