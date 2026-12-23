import React from 'react'

const paths = {
  back: <><path d='M19 12H5' /><path d='M11 6l-6 6 6 6' /></>,
  left: <path d='M15 5l-7 7 7 7' />,
  right: <path d='M9 5l7 7-7 7' />,
  plus: <><path d='M12 5v14' /><path d='M5 12h14' /></>,
  more: <><circle cx='5' cy='12' r='1.2' /><circle cx='12' cy='12' r='1.2' /><circle cx='19' cy='12' r='1.2' /></>,
  speaker: <><path d='M4 9.5h3.5L12 5.5v13l-4.5-4H4z' /><path d='M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11' /></>,
  pause: <><path d='M8.5 5.5v13' /><path d='M15.5 5.5v13' /></>,
  play: <path d='M8 5.5l10 6.5-10 6.5z' />,
  stop: <path d='M7 7h10v10H7z' />,
  pencil: <><path d='M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19z' /><path d='M14 7l3 3' /></>,
  share: <><path d='M12 15V4M8 8l4-4 4 4' /><path d='M6 12v7h12v-7' /></>,
  trash: <><path d='M4 7h16M9 7V4.5h6V7M6.5 7l1 13h9l1-13' /><path d='M10 11v6M14 11v6' /></>,
  check: <path d='M5 12.5l4.5 4.5L19 7.5' />,
  sounds: <><path d='M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2' /></>,
  close: <><path d='M6 6l12 12' /><path d='M18 6L6 18' /></>
}

export const Icon = ({ name }) => <svg className='sb-icon' viewBox='0 0 24 24' aria-hidden='true'>{paths[name]}</svg>
